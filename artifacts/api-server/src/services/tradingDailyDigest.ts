/** Daily private comparison of observed real trades and skipped calls. */
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { tradingDailyDigestsTable } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import type { WalletPositionSummary } from "./tradingWalletWatcher";
import { loadTradingCohort, type RlDecisionRow } from "./rlDatasetService";
import { validateDiscordWebhookUrl } from "./monetizationWebhook";

type WalletKind = "manual" | "bot" | "other";
type GroupStats = { count: number; closed: number; realizedPnlSol: number; winRate: number | null;
  avgEntryLatencySec: number | null; avgSlippagePct: number | null; avgExitEfficiency: number | null };

function mean(values: Array<number | null>): number | null {
  const numbers = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null;
}

type DigestPosition = Pick<WalletPositionSummary, "matchedCallId" | "walletAddress" | "status" | "realizedPnlSol" |
  "realizedMultiple" | "totalFeeLamports" | "entryLatencySec" | "slippageVsCallPct" | "firstBuyAt">;

export function summarizeTradingDay(rows: RlDecisionRow[], manualWallets: Set<string>, botWallets: Set<string>,
  positions?: DigestPosition[]) {
  const calls = rows.filter((row) => row.record_type === "call");
  const cohort = (certified: 0 | 1) => {
    const settled = calls.filter((row) => row.caller_certified_at_call === certified && row.ret_24h_mult !== null);
    return { calls: calls.filter((row) => row.caller_certified_at_call === certified).length,
      settled: settled.length,
      hit2xRate: settled.length ? settled.filter((row) => (row.ath_24h_multiplier ?? 0) >= 2).length / settled.length : null };
  };
  const taken = rows.filter((row) => row.record_type === "call" && row.action_taken === 1);
  const skipped = rows.filter((row) => row.record_type === "call" && row.action_taken === 0);
  // Keep the dataset one row per call, but compare the first entry of each wallet independently.
  const byCall = new Map(taken.map(row => [row.call_id, row]));
  const seen = new Set<string>();
  const entries = positions ? [...positions].sort((a, b) => a.firstBuyAt.getTime() - b.firstBuyAt.getTime())
    .flatMap(pos => {
      const call = byCall.get(pos.matchedCallId);
      const key = pos.matchedCallId + ":" + pos.walletAddress;
      if (!call || seen.has(key)) return [];
      seen.add(key);
      return [{ wallet_address: pos.walletAddress, position_status: pos.status,
        realized_pnl_sol: pos.realizedPnlSol, total_fee_lamports: pos.totalFeeLamports,
        entry_latency_sec: pos.entryLatencySec, slippage_vs_call_pct: pos.slippageVsCallPct,
        exit_efficiency: pos.realizedMultiple !== null && call.ath_24h_multiplier
          ? pos.realizedMultiple / call.ath_24h_multiplier : null }];
    }) : taken;
  const groups: Record<WalletKind, GroupStats> = {
    manual: null as unknown as GroupStats, bot: null as unknown as GroupStats, other: null as unknown as GroupStats,
  };
  for (const kind of ["manual", "bot", "other"] as const) {
    const group = entries.filter((row) => {
      if (kind === "manual") return !!row.wallet_address && manualWallets.has(row.wallet_address);
      if (kind === "bot") return !!row.wallet_address && botWallets.has(row.wallet_address);
      return !row.wallet_address || (!manualWallets.has(row.wallet_address) && !botWallets.has(row.wallet_address));
    });
    const closed = group.filter((row) => row.position_status === "closed" && row.realized_pnl_sol !== null);
    const net = closed.map(row => (row.realized_pnl_sol ?? 0) - (row.total_fee_lamports ?? 0) / 1e9);
    groups[kind] = {
      count: group.length, closed: closed.length,
      realizedPnlSol: net.reduce((sum, value) => sum + value, 0),
      winRate: closed.length ? net.filter(value => value > 0).length / closed.length : null,
      avgEntryLatencySec: mean(group.map((row) => row.entry_latency_sec)),
      avgSlippagePct: mean(group.map((row) => row.slippage_vs_call_pct)),
      avgExitEfficiency: mean(closed.map((row) => row.exit_efficiency)),
    };
  }
  const missed = skipped.filter((row) => row.ret_24h_mult !== null)
    .sort((a, b) => (b.ath_24h_multiplier ?? 0) - (a.ath_24h_multiplier ?? 0))
    .slice(0, 5).map((row) => ({ callId: row.call_id, mint: row.mint,
      observedAth: row.ath_24h_multiplier, ret24h: row.ret_24h_mult }));
  return { taken: taken.length, skipped: skipped.length, certified: cohort(1), otherCallers: cohort(0), groups, missed };
}

function walletSet(raw: string | undefined): Set<string> {
  return new Set((raw ?? "").split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean));
}

function fmt(value: number | null, suffix = ""): string {
  return value === null ? "N/A" : `${value.toFixed(2)}${suffix}`;
}

export async function sendTradingDailyDigestOnce(now = new Date(), fetcher = fetch): Promise<boolean> {
  const url = validateDiscordWebhookUrl(process.env["TRADING_DIGEST_WEBHOOK_URL"] ?? process.env["TEAM_MONETIZATION_WEBHOOK_URL"]);
  if (!url) return false;
  // Wait a complete extra day so every call in the window can have its 24h label.
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const since = new Date(today.getTime() - 2 * 86400_000);
  const until = new Date(since.getTime() + 86400_000 - 1);
  const day = since.toISOString().slice(0, 10);
  const [existing] = await db.select().from(tradingDailyDigestsTable).where(eq(tradingDailyDigestsTable.day, day)).limit(1);
  if (existing?.status === "sent") return false;
  const { rows, positions } = await loadTradingCohort({ since, until, includeUncalled: true, limit: 10_000 });
  const summary = summarizeTradingDay(rows,
    walletSet(process.env["TRADING_MANUAL_WALLET_ADDRESSES"]),
    walletSet(process.env["TRADING_BOT_WALLET_ADDRESSES"]), positions);
  const lines = (["manual", "bot", "other"] as const).map((kind) => {
    const group = summary.groups[kind];
    return `${kind}: ${group.count} taken · ${group.closed} closed · ${fmt(group.realizedPnlSol, " SOL")} realized · ${fmt(group.winRate === null ? null : group.winRate * 100, "%")} wins · ${fmt(group.avgEntryLatencySec, "s")} latency · ${fmt(group.avgSlippagePct, "%")} slippage · ${fmt(group.avgExitEfficiency)} exit efficiency`;
  });
  const missed = summary.missed.map((row) => `#${row.callId} ${row.mint} · observed ATH ${fmt(row.observedAth, "×")} · 24h ${fmt(row.ret24h, "×")}`);
  const payload = { allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
    embeds: [{ title: `Scanny trading digest · ${day} UTC`, color: 0x00e5ff,
      description: `${summary.taken} taken / ${summary.skipped} skipped calls\nCertified at call: ${summary.certified.calls} calls · ${summary.certified.settled} settled · ${fmt(summary.certified.hit2xRate === null ? null : summary.certified.hit2xRate * 100, "%")} reached 2×\nOther callers: ${summary.otherCallers.calls} calls · ${summary.otherCallers.settled} settled · ${fmt(summary.otherCallers.hit2xRate === null ? null : summary.otherCallers.hit2xRate * 100, "%")} reached 2×\n\n${lines.join("\n")}\n\nTop missed runners:\n${missed.join("\n") || "None with settled 24h data"}`.slice(0, 4000),
      footer: { text: "Observed 24h peak · Closed SOL trades net of recorded transaction fees" } }] };
  await db.insert(tradingDailyDigestsTable).values({ day }).onConflictDoNothing();
  try {
    const response = await fetcher(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload), redirect: "error", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`Discord digest HTTP ${response.status}`);
    await db.update(tradingDailyDigestsTable).set({ status: "sent", sentAt: new Date() })
      .where(eq(tradingDailyDigestsTable.day, day));
    return true;
  } catch { logger.warn("Trading daily digest delivery failed."); return false; }
}

let timer: NodeJS.Timeout | null = null;
export function startTradingDailyDigest(): void {
  if (timer || !process.env["TRADING_WALLET_ADDRESSES"]) return;
  void sendTradingDailyDigestOnce().catch(() => logger.warn("Trading digest failed."));
  timer = setInterval(() => { void sendTradingDailyDigestOnce().catch(() => logger.warn("Trading digest failed.")); }, 3600_000);
  timer.unref?.();
}
