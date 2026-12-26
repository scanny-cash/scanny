import { CALL_WINDOW_MS } from "./certificationEngine";
import { inPriorCallWindow, isPriorCheckpoint } from "./priorCallEvidence";
import { invalidEntry } from "./entryReview";
/** Read-only Scanny decision snapshot delivered to an independently operated private service. */
import { createHmac } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNotNull, lt, lte, not } from "drizzle-orm";
import { db } from "@workspace/db";
import { callOutcomeSnapshotsTable, callPeakObservationsTable, callsTable, callThesesTable,
  privateTraderSignalOutboxTable, type Call, type CallOutcomeSnapshot } from "@workspace/db/schema";
import type { GroupCaller } from "./callerGroupService";
import type { LiveTokenAnalytics } from "./solanaScanner";
import { getSmartMoneyConfluence, getConfiguredSmartMoneyWallets } from "./smartMoneyWatcher";

export interface PriorCallerStats {
  priorCalls: number;
  priorHits: number;
  priorHitRate: number | null;
  priorAvgAth: number | null;
  prior7dCalls: number;
  prior7dHitRate: number | null;
  multiCallerCount1h: number;
}

export function calculatePriorCallerStats(input: {
  at: Date;
  history: Array<Pick<Call, "id" | "calledAt" | "mint"> & { entryPriceUsd?: number }>;
  snapshots: Array<Pick<CallOutcomeSnapshot,
    "callId" | "mint" | "targetAt" | "capturedAt" | "pairDead" | "athMultipleSoFar">>;
  peaks?: Array<{ callId: number; observedAt: Date; athMultiplier: number }>;
  multiCallerCount1h: number;
}): PriorCallerStats {
  const atMs = input.at.getTime();
  const recentMs = atMs - 7 * 86400_000;
  const latestAth = new Map<number, number>();
  const priced = new Set<number>();
  const calls = new Map(input.history.map(call => [call.id, call]));
  for (const snap of input.snapshots) {
    const call = calls.get(snap.callId);
    if (!call || !isPriorCheckpoint(call, snap, atMs)) continue;
    priced.add(snap.callId);
    latestAth.set(snap.callId, Math.max(latestAth.get(snap.callId) ?? 1, snap.athMultipleSoFar ?? 1));
  }
  for (const peak of input.peaks ?? []) {
    const call = calls.get(peak.callId);
    if (!call || !inPriorCallWindow(call, peak.observedAt, atMs)) continue;
    latestAth.set(peak.callId, Math.max(latestAth.get(peak.callId) ?? 1, peak.athMultiplier));
  }
  const previous = input.history.filter((call) =>
    call.calledAt.getTime() < atMs && (call.entryPriceUsd === undefined || call.entryPriceUsd > 0) &&
    (atMs - call.calledAt.getTime() < CALL_WINDOW_MS || priced.has(call.id) || (latestAth.get(call.id) ?? 1) >= 1.5));
  const hits = previous.filter((call) => (latestAth.get(call.id) ?? 1) >= 1.5).length;
  const recent = previous.filter((call) => call.calledAt.getTime() >= recentMs);
  const recentHits = recent.filter((call) => (latestAth.get(call.id) ?? 1) >= 1.5).length;
  return {
    priorCalls: previous.length,
    priorHits: hits,
    priorHitRate: previous.length ? hits / previous.length : null,
    priorAvgAth: previous.length
      ? previous.reduce((sum, call) => sum + (latestAth.get(call.id) ?? 1), 0) / previous.length : null,
    prior7dCalls: recent.length,
    prior7dHitRate: recent.length ? recentHits / recent.length : null,
    multiCallerCount1h: input.multiCallerCount1h,
  };
}

export async function loadPriorCallerStats(call: Call): Promise<PriorCallerStats> {
  const history = await db.select({ id: callsTable.id, mint: callsTable.mint,
    calledAt: callsTable.calledAt, entryPriceUsd: callsTable.entryPriceUsd })
    .from(callsTable)
    .where(and(eq(callsTable.callerId, call.callerId), eq(callsTable.guildId, call.guildId), lt(callsTable.calledAt, call.calledAt), not(invalidEntry)));
  const [snapshots, peaks] = history.length
    ? await Promise.all([
      db.select({ callId: callOutcomeSnapshotsTable.callId, capturedAt: callOutcomeSnapshotsTable.capturedAt,
        mint: callOutcomeSnapshotsTable.mint, targetAt: callOutcomeSnapshotsTable.targetAt,
        pairDead: callOutcomeSnapshotsTable.pairDead, athMultipleSoFar: callOutcomeSnapshotsTable.athMultipleSoFar })
      .from(callOutcomeSnapshotsTable)
      .where(and(inArray(callOutcomeSnapshotsTable.callId, history.map((item) => item.id)), lte(callOutcomeSnapshotsTable.capturedAt, call.calledAt),
        gt(callOutcomeSnapshotsTable.priceUsd, 0), gt(callOutcomeSnapshotsTable.liquidityUsd, 0),
        isNotNull(callOutcomeSnapshotsTable.returnMultiple), eq(callOutcomeSnapshotsTable.pairDead, false))),
      db.select({ callId: callPeakObservationsTable.callId, observedAt: callPeakObservationsTable.observedAt,
        athMultiplier: callPeakObservationsTable.athMultiplier }).from(callPeakObservationsTable)
        .where(and(inArray(callPeakObservationsTable.callId, history.map((item) => item.id)),
          lte(callPeakObservationsTable.observedAt, call.calledAt))),
    ]) : [[], []];
  const sameMint = await db.select({ callerId: callsTable.callerId }).from(callsTable)
    .where(and(eq(callsTable.mint, call.mint), gte(callsTable.calledAt, new Date(call.calledAt.getTime() - 3600_000)),
      lt(callsTable.calledAt, call.calledAt)));
  return calculatePriorCallerStats({ at: call.calledAt, history, snapshots, peaks,
    multiCallerCount1h: new Set(sameMint.map((item) => item.callerId)).size });
}

export function buildPrivateTraderSignal(input: {
  call: Call;
  caller: GroupCaller;
  scan: LiveTokenAnalytics;
  stats: PriorCallerStats;
  thesisText: string | null;
  smartMoney?: { walletsInMint5m: number | null; walletsInMint1h: number | null; netSol1h: number | null };
}) {
  const { call, caller, scan, stats } = input;
  return {
    version: 1 as const,
    callId: call.id,
    isFirstCall: call.isFirstCall,
    calledAt: call.calledAt.toISOString(),
    mint: call.mint,
    source: { guildId: call.guildId, channelId: call.channelId, callerId: call.callerId },
    scan: {
      symbol: scan.symbol, name: scan.name, priceUsd: scan.priceUsd,
      marketCapUsd: scan.marketCapUsd, liquidityUsd: scan.liquidityUsd,
      volume5mUsd: scan.volume5mUsd, volume1hUsd: scan.volume1hUsd,
      volume6hUsd: scan.volume6hUsd, volume24hUsd: scan.volume24hUsd,
      priceChange5m: scan.priceChange5m, priceChange1h: scan.priceChange1h,
      priceChange6h: scan.priceChange6h, priceChange24h: scan.priceChange24h,
      buys5m: scan.buys5m, sells5m: scan.sells5m, buys24h: scan.buys24h, sells24h: scan.sells24h,
      top10HolderPct: scan.top10HolderPct, mintAuthorityRevoked: scan.mintAuthorityRevoked,
      freezeAuthorityRevoked: scan.freezeAuthorityRevoked, riskScore: scan.riskScore,
      riskFlags: scan.riskFlags, lpBurnedPct: scan.lpBurnedPct, isPumpFun: scan.isPumpFun,
      pairCreatedAt: scan.pairCreatedAt,
      priceSource: scan.dataSources?.find(source => source === "geckoterminal" || source === "jupiter") ?? null,
      webacy: {
        bundlerPct: scan.solanaTrackerMetrics?.bundlers.percentage ?? null,
        sniperPct: scan.solanaTrackerMetrics?.snipers.percentage ?? null,
        devPct: scan.solanaTrackerMetrics?.devPercentage ?? null,
        holderCount: scan.solanaTrackerMetrics?.holderCount ?? null,
        webacyRisk: scan.solanaTrackerMetrics?.webacyRisk ?? null,
        earlyBuyers: scan.solanaTrackerMetrics?.earlyBuyers ?? null,
        earlyHoldingPct: scan.solanaTrackerMetrics?.earlyHoldingPct ?? null,
        earlyRetention: scan.solanaTrackerMetrics?.earlyRetention ?? null,
      },
    },
    thesisText: input.thesisText,
    caller: { certifiedAtCall: caller.certificationStatus === "certified", ...stats },
    smartMoney: input.smartMoney ?? { walletsInMint5m: null, walletsInMint1h: null, netSol1h: null },
  };
}

function validateDestination(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.hash) return null;
    return url.href;
  } catch { return null; }
}

export async function postPrivateTraderSignal(signal: ReturnType<typeof buildPrivateTraderSignal>,
  options: { url?: string; secret?: string; fetch?: typeof globalThis.fetch } = {}): Promise<boolean> {
  const url = validateDestination(options.url ?? process.env["PRIVATE_TRADER_WEBHOOK_URL"]);
  const secret = options.secret ?? process.env["PRIVATE_TRADER_WEBHOOK_SECRET"];
  if (!url || !secret || secret.length < 32) return false;
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify(signal);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  try {
    const response = await (options.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Scanny-Timestamp": String(timestamp), "X-Scanny-Signature": signature },
      body, redirect: "error", signal: AbortSignal.timeout(4_000),
    });
    return response.ok;
  } catch { return false; }
}

export async function sendNewCallPrivateSignal(call: Call, caller: GroupCaller, scan: LiveTokenAnalytics): Promise<boolean> {
  if (!process.env["PRIVATE_TRADER_WEBHOOK_URL"]) return false;
  const [stats, theses, smartMoney] = await Promise.all([
    loadPriorCallerStats(call),
    db.select({ thesis: callThesesTable.thesis }).from(callThesesTable)
      .where(and(eq(callThesesTable.callId, call.id), lte(callThesesTable.createdAt, call.calledAt))).limit(1),
    getConfiguredSmartMoneyWallets().length ? getSmartMoneyConfluence(call.mint, call.calledAt) : Promise.resolve(undefined),
  ]);
  const payload = buildPrivateTraderSignal({ call, caller, scan, stats,
    thesisText: theses[0]?.thesis ?? null, smartMoney });
  await db.insert(privateTraderSignalOutboxTable).values({ callId: call.id, payload })
    .onConflictDoNothing();
  void deliverPrivateTraderOutboxCall(call.id).catch(() => {});
  return true;
}

async function deliverPrivateTraderOutboxCall(callId: number): Promise<boolean> {
  const [row] = await db.select().from(privateTraderSignalOutboxTable)
    .where(eq(privateTraderSignalOutboxTable.callId, callId)).limit(1);
  if (!row || row.status === "sent") return false;
  const delivered = await postPrivateTraderSignal(row.payload as ReturnType<typeof buildPrivateTraderSignal>);
  if (delivered) {
    await db.update(privateTraderSignalOutboxTable).set({ status: "sent", sentAt: new Date(), attempts: row.attempts + 1 })
      .where(eq(privateTraderSignalOutboxTable.callId, callId));
  } else {
    const delayMs = Math.min(3600_000, 30_000 * 2 ** Math.min(row.attempts, 7));
    await db.update(privateTraderSignalOutboxTable).set({ attempts: row.attempts + 1,
      nextAttemptAt: new Date(Date.now() + delayMs) })
      .where(eq(privateTraderSignalOutboxTable.callId, callId));
  }
  return delivered;
}

let outboxTimer: NodeJS.Timeout | null = null;
let outboxInFlight = false;
export async function pollPrivateTraderOutboxOnce(now = new Date()): Promise<number> {
  if (outboxInFlight || !process.env["PRIVATE_TRADER_WEBHOOK_URL"]) return 0;
  outboxInFlight = true;
  try {
    const pending = await db.select({ callId: privateTraderSignalOutboxTable.callId })
      .from(privateTraderSignalOutboxTable)
      .where(and(eq(privateTraderSignalOutboxTable.status, "pending"),
        lte(privateTraderSignalOutboxTable.nextAttemptAt, now)))
      .orderBy(asc(privateTraderSignalOutboxTable.nextAttemptAt)).limit(100);
    let sent = 0;
    for (const item of pending) if (await deliverPrivateTraderOutboxCall(item.callId)) sent += 1;
    return sent;
  } finally { outboxInFlight = false; }
}

export function startPrivateTraderOutbox(): void {
  if (outboxTimer || !process.env["PRIVATE_TRADER_WEBHOOK_URL"]) return;
  void pollPrivateTraderOutboxOnce().catch(() => {});
  outboxTimer = setInterval(() => { void pollPrivateTraderOutboxOnce().catch(() => {}); }, 30_000);
  outboxTimer.unref?.();
}
