import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@workspace/db";
import { callerGroupProfilesTable as profiles, callersTable, callsTable } from "@workspace/db/schema";
import type { CallerTradeTotals } from "@workspace/api-zod";
import { evaluateCallerCertification, scoredCallFields, type CallMetricInput } from "./certificationEngine";
import { resolveVerdict } from "./callStatus";
import { loadRewardStanding, privateTraderEndpoint, type RewardStanding } from "./rewardStanding";

const amount = z.string().regex(/^-?\d{1,24}$/);
const pilotExport = z.object({
  trades: z.array(z.object({
    call_id: z.int().positive(),
    mint: z.string().min(1),
    state: z.enum(["open", "closed", "buying", "selling", "uncertain", "failed"]),
    current_value_lamports: amount.nullable(),
    updated_at: z.string(),
    exit_reason: z.string().nullable(),
  })),
  attempts: z.array(z.object({
    call_id: z.int().positive(),
    signature: z.string().min(1),
    side: z.enum(["buy", "sell"]),
    settled_at: z.string().nullable(),
    sol_delta: amount.nullable(),
    token_delta: amount.nullable(),
  })),
});
type Pilot = z.infer<typeof pilotExport>;
type ObservedCall = CallMetricInput & { id: number; mint: string };
type Caller = { callerId: number; username: string; displayName: string; groups: number; history: ObservedCall[] };

export async function loadPilotExport(env = process.env, fetcher = fetch): Promise<Pilot | null> {
  const token = env["TRADING_DATASET_EXPORT_TOKEN"];
  const raw = env["PRIVATE_TRADER_WEBHOOK_URL"];
  if (!raw || !token || !/^[!-~]{32,256}$/.test(token)) return null;
  try {
    const url = privateTraderEndpoint(raw, "/pilot-export");
    if (!url) return null;
    // Only events are paginated. Skip their raw payloads, keeping trades and receipts.
    url.searchParams.set("after", String(Number.MAX_SAFE_INTEGER));
    const response = await fetcher(url, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return null;
    return pilotExport.parse(await response.json());
  } catch {
    return null;
  }
}

// Never infer attribution by token or proximity. A trade must match the exact
// source call and mint in a group where this caller is currently certified.
export function summarizeFills(pilot: Pilot, now: number) {
  const receipts = new Map<number, Pilot["attempts"]>();
  const signatures = new Set<string>();
  for (const attempt of pilot.attempts) {
    if (signatures.has(attempt.signature)) return null;
    signatures.add(attempt.signature);
    if (!attempt.settled_at) continue;
    const rows = receipts.get(attempt.call_id) ?? [];
    rows.push(attempt);
    receipts.set(attempt.call_id, rows);
  }
  const trades = new Map<number, { mint: string; state: "closed" | "open" | "pending"; pnl: bigint | null }>();
  for (const trade of pilot.trades) {
    const { call_id: id, state, mint } = trade;
    if (state === "failed") continue;
    if (trades.has(id)) return null;
    if (state === "buying" || state === "uncertain") {
      trades.set(id, { mint, state: "pending", pnl: null });
      continue;
    }
    const rows = receipts.get(id) ?? [];
    const buys = rows.filter(r => r.side === "buy" && r.token_delta !== null);
    const sells = rows.filter(r => r.side === "sell" && r.token_delta !== null);
    const buy = buys[0];
    if (!buy || buys.length !== 1 || BigInt(buy.token_delta!) <= 0n ||
        rows.some(r => r.sol_delta === null) || BigInt(buy.sol_delta!) >= 0n) return null;
    // Balance deltas already include fees, rent, refunds and failed exit costs.
    const net = rows.reduce((sum, r) => sum + BigInt(r.sol_delta!), 0n);
    if (state === "closed") {
      if (sells.length !== 1 || BigInt(sells[0]!.token_delta!) !== -BigInt(buy.token_delta!)) return null;
      trades.set(id, { mint, state, pnl: net });
    } else {
      if (sells.length) return null;
      const age = now - Date.parse(trade.updated_at);
      const mark = trade.current_value_lamports;
      const fresh = state === "open" && !trade.exit_reason && age >= 0 && age <= 90_000;
      trades.set(id, { mint, state: "open", pnl: fresh && mark && BigInt(mark) >= 0n ? net + BigInt(mark) : null });
    }
  }
  return trades;
}

function tradeTotals(history: ObservedCall[], trades: ReturnType<typeof summarizeFills>): CallerTradeTotals | null {
  if (!trades) return null;
  let open = 0, pending = 0, closed = 0, wins = 0, realized = 0n;
  let estimate: bigint | null = 0n;
  for (const call of history) {
    const trade = trades.get(call.id);
    if (!trade || trade.mint !== call.mint) continue;
    if (trade.state === "pending") pending++;
    if (trade.state === "closed" && trade.pnl !== null) {
      closed++;
      realized += trade.pnl;
      if (trade.pnl > 0n) wins++;
    }
    if (trade.state === "open") {
      open++;
      if (trade.pnl === null) estimate = null;
      else if (estimate !== null) estimate += trade.pnl;
    }
  }
  return { open, pending, closed, wins, realizedLamports: String(realized),
    estimatedLamports: open && estimate !== null ? String(estimate) : null };
}

export function buildPerformance(callers: Caller[], standings: Map<number, RewardStanding | null>,
  pilot: Pilot | null, now = Date.now()) {
  const trades = pilot && summarizeFills(pilot, now);
  return {
    checkedAt: new Date(now), tradesAvailable: trades !== null,
    callers: callers.map(({ history, callerId, username, displayName, groups }) => {
      const standing = standings.get(callerId);
      const score = evaluateCallerCertification(history, now);
      return {
        callerId, displayName, username, groups,
        status: resolveVerdict("certified", true, standing),
        points: standing?.state === "ledger" ? standing.points : null,
        calls: score.totalCallsCount, hits: score.positiveCallsCount,
        trades: tradeTotals(history, trades),
      };
    }),
  };
}

async function snapshot() {
  const rows = await db.select({
    callerId: callersTable.id, username: callersTable.username, displayName: callersTable.displayName,
    profileId: profiles.id, call: scoredCallFields,
  }).from(profiles).innerJoin(callersTable, eq(profiles.callerId, callersTable.id))
    .leftJoin(callsTable, and(eq(callsTable.callerId, profiles.callerId), eq(callsTable.guildId, profiles.guildId)))
    .where(eq(profiles.certificationStatus, "certified"));
  const users = new Map<number, Caller>();
  const groups = new Set<number>();
  for (const { callerId, username, displayName, profileId, call } of rows) {
    const user: Caller = users.get(callerId) ?? { callerId, username, displayName, groups: 0, history: [] };
    if (!groups.has(profileId)) user.groups++;
    groups.add(profileId);
    if (call?.id) user.history.push(call);
    users.set(callerId, user);
  }
  const callers = [...users.values()];
  const standings = new Map<number, RewardStanding | null>();
  const queue = [...users.keys()];
  const deadline = Date.now() + 4_000;
  async function worker() {
    while (queue.length && Date.now() < deadline) {
      const id = queue.shift()!;
      standings.set(id, await loadRewardStanding(id));
    }
  }
  const [pilot] = await Promise.all([
    callers.length ? loadPilotExport() : null,
    ...Array.from({ length: Math.min(5, callers.length) }, worker),
  ]);
  return buildPerformance(callers, standings, pilot);
}

// Multiple team tabs share the same bounded fan-out. Never cache raw receipts.
let current: ReturnType<typeof snapshot> | undefined;
export function loadCallerPerformance() {
  if (!current) {
    current = snapshot().then(result => {
      setTimeout(() => { current = undefined; }, 10_000).unref();
      return result;
    }, error => { current = undefined; throw error; });
  }
  return current;
}
