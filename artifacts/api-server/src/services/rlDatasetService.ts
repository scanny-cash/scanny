/**
 * Leak-Free RL/ML Decision Dataset Builder
 * ========================================
 * Joins Scanny calls, point-in-time scan features, caller theses, strictly
 * prior caller statistics (no future lookahead), observed trading-wallet
 * actions/positions (taken vs skipped), and fixed-horizon counterfactual
 * outcomes (+5m, +15m, +1h, +4h, +24h) into flat rows exportable as JSONL,
 * CSV, or JSON for offline RL / supervised ML decision models.
 */

import { asc, desc, eq, gte, lte, and } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callOutcomeSnapshotsTable,
  callPeakObservationsTable,
  smartMoneySwapsTable,
  certificationAuditLogTable,
  callsTable,
  callThesesTable,
  callersTable,
  tokenScansTable,
  tradingWalletTradesTable,
  type Call,
  type CallOutcomeSnapshot,
  type CallPeakObservation,
  type SmartMoneySwap,
  type CertificationAuditLog,
  type CallThesis,
  type TokenScan,
} from "@workspace/db/schema";
import {
  computeWalletPositions,
  type WalletPositionSummary,
} from "./tradingWalletWatcher";
import { calculateSmartMoneyConfluence, getConfiguredSmartMoneyWallets } from "./smartMoneyWatcher";

const HIT_THRESHOLD_MULTIPLIER = 1.5;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

// The old and new API replicas briefly overlapped during the feed change.
const SOURCE_CUTOVER = Date.parse("2026-12-26T13:48:00Z");
export function entryPriceSource(scan: Pick<TokenScan, "mint" | "guildId" | "priceUsd" | "scannedAt" | "rawSnapshot"> | null, call: Pick<Call, "mint" | "calledAt" | "guildId" | "entryPriceUsd">) {
  const at = call.calledAt.getTime();
  if (!scan || at < SOURCE_CUTOVER || scan.mint !== call.mint || scan.guildId !== call.guildId ||
      scan.priceUsd !== call.entryPriceUsd || !(scan.priceUsd > 0) ||
      scan.scannedAt.getTime() < Math.max(SOURCE_CUTOVER, at - 30_000) || scan.scannedAt.getTime() > at) return null;
  const sources = scan.rawSnapshot?.["dataSources"];
  if (!Array.isArray(sources) || sources.includes("dexscreener")) return null;
  const prices = sources.filter(source => source === "geckoterminal" || source === "jupiter");
  return prices.length === 1 ? prices[0] as "geckoterminal" | "jupiter" : null;
}

// V1 exports had no version or short-horizon timing. Append these columns so
// existing CSV offsets and raw observed return multiples keep their meaning.
// Missing, unverified and uncalled observations have no snapshot to timestamp.
function checkpointTiming(s5m?: CallOutcomeSnapshot, s15m?: CallOutcomeSnapshot,
                          s1h?: CallOutcomeSnapshot, s4h?: CallOutcomeSnapshot) {
  return {
    dataset_schema_version: 2 as const,
    outcome_5m_target_at: s5m?.targetAt.toISOString() ?? null,
    outcome_5m_captured_at: s5m?.capturedAt.toISOString() ?? null,
    outcome_5m_capture_lag_sec: s5m?.captureLagSec ?? null,
    outcome_15m_target_at: s15m?.targetAt.toISOString() ?? null,
    outcome_15m_captured_at: s15m?.capturedAt.toISOString() ?? null,
    outcome_15m_capture_lag_sec: s15m?.captureLagSec ?? null,
    outcome_1h_target_at: s1h?.targetAt.toISOString() ?? null,
    outcome_1h_captured_at: s1h?.capturedAt.toISOString() ?? null,
    outcome_1h_capture_lag_sec: s1h?.captureLagSec ?? null,
    outcome_4h_target_at: s4h?.targetAt.toISOString() ?? null,
    outcome_4h_captured_at: s4h?.capturedAt.toISOString() ?? null,
    outcome_4h_capture_lag_sec: s4h?.captureLagSec ?? null,
  };
}

// For evaluation only. Raw ret_* values can be late. Select an explicit
// tolerance to include delayed observations. Never infer timestamps for v1.
const targetSeconds = { "5m": 300, "15m": 900, "1h": 3600, "4h": 14400 };
export function returnWithinLag(
  row: Partial<RlDecisionRow>,
  horizon: keyof typeof targetSeconds,
  maxLagSec = 0,
): number | null {
  const multiple = row[`ret_${horizon}_mult`];
  const target = row[`outcome_${horizon}_target_at`];
  const captured = row[`outcome_${horizon}_captured_at`];
  const lag = row[`outcome_${horizon}_capture_lag_sec`];
  if (row.dataset_schema_version !== 2 || row.record_type !== "call" ||
      !row.called_at || !target || !captured || lag == null || !Number.isFinite(lag) ||
      !Number.isFinite(maxLagSec) || lag < 0 || lag > maxLagSec ||
      multiple == null || !Number.isFinite(multiple) || multiple <= 0) return null;
  const targetMs = Date.parse(target);
  if (targetMs !== Date.parse(row.called_at) + targetSeconds[horizon] * 1000 ||
      (Date.parse(captured) - targetMs) / 1000 !== lag) return null;
  return multiple;
}

export interface RlDecisionRow extends ReturnType<typeof checkpointTiming> {
  // Identifiers
  record_type: "call" | "uncalled_trade";
  call_id: number | null;
  called_at: string;
  guild_id: string | null;
  channel_id: string | null;
  mint: string;
  symbol: string | null;
  caller_id: number | null;
  caller_username: string | null;
  caller_certified_at_call: 0 | 1;
  is_first_call: number | null;

  // State s_t — Token / market snapshot at call time
  entry_price_usd: number | null;
  entry_price_source: "geckoterminal" | "jupiter" | null;
  entry_mcap_usd: number | null;
  liquidity_usd: number | null;
  mcap_to_liq_ratio: number | null;
  vol_5m_usd: number | null;
  vol_1h_usd: number | null;
  vol_6h_usd: number | null;
  vol_24h_usd: number | null;
  chg_5m_pct: number | null;
  chg_1h_pct: number | null;
  chg_6h_pct: number | null;
  chg_24h_pct: number | null;
  buys_24h: number | null;
  sells_24h: number | null;
  buy_sell_ratio_24h: number | null;
  top10_holder_pct: number | null;
  risk_score: number | null;
  risk_level: string | null;
  risk_flags_count: number | null;
  mint_auth_revoked: number | null;
  freeze_auth_revoked: number | null;
  lp_burned_pct: number | null;
  is_pump_fun: number | null;
  token_age_sec: number | null;
  holder_count: number | null;
  sniper_pct: number | null;
  bundler_pct: number | null;
  fresh_wallet_pct: number | null;
  dev_holds_pct: number | null;
  has_thesis: number;
  thesis_length: number;
  thesis_text: string | null;

  // State s_t — Point-in-time caller history (STRICTLY prior to called_at)
  caller_prior_calls: number | null;
  caller_prior_hits: number | null;
  caller_prior_hit_rate: number | null;
  caller_prior_avg_ath: number | null;
  caller_prior_7d_calls: number | null;
  caller_prior_7d_hit_rate: number | null;
  smart_wallets_in_mint_5m: number | null;
  smart_wallets_in_mint_1h: number | null;
  smart_money_net_sol_1h: number | null;

  // Action a_t — Observed trading wallet behavior
  action_taken: 0 | 1;
  position_status: "skipped" | "open" | "closed";
  wallet_address: string | null;
  matched_wallet_addresses: string | null;
  trade_count_buys: number;
  trade_count_sells: number;
  entry_latency_sec: number | null;
  slippage_vs_call_pct: number | null;
  buy_quote_usd: number | null;
  buy_sol: number | null;
  avg_entry_price_usd: number | null;
  avg_exit_price_usd: number | null;
  hold_duration_sec: number | null;
  realized_pnl_usd: number | null;
  realized_pnl_sol: number | null;
  realized_roi_pct: number | null;
  realized_multiple: number | null;
  total_fee_lamports: number | null;

  // Reward / Counterfactual r_t — Fixed horizons & peak outcomes
  ret_5m_mult: number | null;
  ret_15m_mult: number | null;
  ret_1h_mult: number | null;
  ret_4h_mult: number | null;
  ret_24h_mult: number | null;
  liq_1h_usd: number | null;
  liq_24h_usd: number | null;
  pair_dead_1h: number | null;
  pair_dead_24h: number | null;
  ath_24h_multiplier: number | null;
  outcome_24h_captured_at: string | null;
  ath_multiplier: number | null;
  ath_observed_at: string | null;
  time_to_ath_sec: number | null;
  current_multiplier: number | null;
  hit_1_5x: number | null;
  hit_2x: number | null;
  hit_3x: number | null;
  exit_efficiency: number | null;
}

function readNumericField(
  obj: Record<string, unknown> | null | undefined,
  ...paths: string[][]
): number | null {
  if (!obj) return null;
  for (const path of paths) {
    let cursor: unknown = obj;
    for (const key of path) {
      if (cursor === null || typeof cursor !== "object") {
        cursor = undefined;
        break;
      }
      cursor = (cursor as Record<string, unknown>)[key];
    }
    if (typeof cursor === "number" && Number.isFinite(cursor)) return cursor;
  }
  return null;
}

function boolToInt(value: boolean | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return value ? 1 : 0;
}

/**
 * Pure dataset assembler so point-in-time caller statistics, scan matching,
 * action joins, and counterfactual outcomes can be deterministically unit-tested.
 */
export function buildRlDecisionDataset(input: {
  calls: Array<Call & { callerUsername: string | null }>;
  allCallsForHistory: Array<
    Pick<Call, "id" | "callerId" | "guildId" | "calledAt" | "athMultiplier" | "mint" | "entryPriceUsd">
  >;
  scans: TokenScan[];
  theses: CallThesis[];
  snapshots: CallOutcomeSnapshot[];
  peakObservations?: CallPeakObservation[];
  smartMoneySwaps?: SmartMoneySwap[];
  smartMoneyConfigured?: boolean;
  certificationEvents?: CertificationAuditLog[];
  positions: WalletPositionSummary[];
  includeUncalled?: boolean;
}): RlDecisionRow[] {
  // Index scans by mint sorted descending by scannedAt for fast point-in-time lookup
  const scansByMint = new Map<string, TokenScan[]>();
  const entryByCall = new Map<number, TokenScan>();
  const reviewed = new Map<number, TokenScan>();
  for (const scan of input.scans) {
    const review = scan.rawSnapshot?.["_outcomeReview"] as { reason?: string; callId?: number } | undefined;
    if ((review?.reason === "retired_pool" || review?.reason === "conflicting_pools") &&
        typeof review.callId === "number") reviewed.set(review.callId, scan);
    const entryId = readNumericField(scan.rawSnapshot, ["_botContext", "entryCallId"]);
    if (entryId !== null) entryByCall.set(entryId, scan);
    const list = scansByMint.get(scan.mint) ?? [];
    list.push(scan);
    scansByMint.set(scan.mint, list);
  }
  for (const list of scansByMint.values()) {
    list.sort((a, b) => b.scannedAt.getTime() - a.scannedAt.getTime());
  }
  const smartSwapsByMint = new Map<string, SmartMoneySwap[]>();
  for (const swap of input.smartMoneySwaps ?? []) {
    const list = smartSwapsByMint.get(swap.mint) ?? [];
    list.push(swap);
    smartSwapsByMint.set(swap.mint, list);
  }

  // A thesis is a feature only if it existed when the call was recorded.
  const thesesByCallId = new Map<number, CallThesis[]>();
  for (const thesis of input.theses) {
    if (!thesis.callId) continue;
    const list = thesesByCallId.get(thesis.callId) ?? [];
    list.push(thesis);
    thesesByCallId.set(thesis.callId, list);
  }

  // Index outcome snapshots by `${callId}:${horizon}`
  const snapByKey = new Map<string, CallOutcomeSnapshot>();
  const snapshotsByCallId = new Map<number, CallOutcomeSnapshot[]>();
  for (const snap of input.snapshots) {
    // Older polls recorded a failed price lookup as a dead pool and a
    // -100% return. Keep that row in storage, but never train on the outage.
    if (!(Number(snap.priceUsd) > 0) || !(Number(snap.liquidityUsd) > 0) || snap.returnMultiple == null) continue;
    snapByKey.set(`${snap.callId}:${snap.horizon}`, snap);
    const list = snapshotsByCallId.get(snap.callId) ?? [];
    list.push(snap);
    snapshotsByCallId.set(snap.callId, list);
  }
  const peaksByCallId = new Map<number, CallPeakObservation[]>();
  for (const peak of input.peakObservations ?? []) {
    const list = peaksByCallId.get(peak.callId) ?? [];
    list.push(peak);
    peaksByCallId.set(peak.callId, list);
  }

  // Index positions by matchedCallId (pick earliest/primary position if multiple re-entries)
  const walletsByCallId = new Map<number, Set<string>>();
  const positionByCallId = new Map<number, WalletPositionSummary>();
  for (const pos of [...input.positions].sort(
    (a, b) => a.firstBuyAt.getTime() - b.firstBuyAt.getTime(),
  )) {
    if (pos.matchedCallId === null) continue;
    const wallets = walletsByCallId.get(pos.matchedCallId) ?? new Set<string>();
    wallets.add(pos.walletAddress);
    walletsByCallId.set(pos.matchedCallId, wallets);
    if (!positionByCallId.has(pos.matchedCallId)) {
      positionByCallId.set(pos.matchedCallId, pos);
    }
  }

  // Index full call history per caller sorted ascending by calledAt for leak-free stats
  const historyByCaller = new Map<
    string,
    Array<Pick<Call, "id" | "callerId" | "guildId" | "calledAt" | "athMultiplier" | "mint" | "entryPriceUsd">>
  >();
  for (const c of input.allCallsForHistory) {
    const key = `${c.callerId}:${c.guildId}`;
    const list = historyByCaller.get(key) ?? [];
    list.push(c);
    historyByCaller.set(key, list);
  }
  for (const list of historyByCaller.values()) {
    list.sort((a, b) => a.calledAt.getTime() - b.calledAt.getTime());
  }

  const certificationByCaller = new Map<number, CertificationAuditLog[]>();
  for (const event of input.certificationEvents ?? []) {
    const list = certificationByCaller.get(event.callerId) ?? [];
    list.push(event);
    certificationByCaller.set(event.callerId, list);
  }
  for (const list of certificationByCaller.values()) {
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  const findPointInTimeScan = (mint: string, at: Date, call?: Pick<Call, "id" | "guildId">): TokenScan | null => {
    const entry = call && entryByCall.get(call.id);
    if (entry && entry.mint === mint && entry.guildId === call.guildId &&
        entry.scannedAt.getTime() === at.getTime()) return entry;
    const list = scansByMint.get(mint);
    if (!list) return null;
    const cutoff = at.getTime();
    for (const scan of list) {
      if (call && scan.guildId !== call.guildId) continue;
      if (scan.scannedAt.getTime() <= cutoff) return scan;
    }
    return null;
  };

  function invalid(call: Pick<Call, "id" | "mint" | "guildId" | "calledAt" | "entryPriceUsd">) {
    const review = reviewed.get(call.id);
    return !(call.entryPriceUsd > 0) || !!(review && review.guildId === call.guildId &&
      review.mint === call.mint && +review.scannedAt <= +call.calledAt && +review.scannedAt >= +call.calledAt - 30_000);
  }
  const sourcedIds = new Set(input.allCallsForHistory
    .filter(call => entryPriceSource(findPointInTimeScan(call.mint, call.calledAt, call), call))
    .map(call => call.id));
  const rows: RlDecisionRow[] = [];

  for (const call of input.calls) {
    const calledMs = call.calledAt.getTime();
    const scan = findPointInTimeScan(call.mint, call.calledAt, call);
    const thesis = (thesesByCallId.get(call.id) ?? [])
      .filter((item) => item.createdAt.getTime() <= calledMs)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0] ?? null;
    const pos = positionByCallId.get(call.id) ?? null;
    const smartMoney = input.smartMoneyConfigured
      ? calculateSmartMoneyConfluence(smartSwapsByMint.get(call.mint) ?? [], call.calledAt) : null;
    const certificationAtCall = (certificationByCaller.get(call.callerId) ?? [])
      .filter((event) => event.createdAt.getTime() <= calledMs &&
        (event.guildId === null || event.guildId === call.guildId))
      .at(-1)?.newStatus;

    // Strictly prior caller history (zero lookahead leakage)
    const callerHistory = historyByCaller.get(`${call.callerId}:${call.guildId}`) ?? [];
    let priorCalls = 0;
    let priorHits = 0;
    let priorAthSum = 0;
    let prior7dCalls = 0;
    let prior7dHits = 0;
    const sevenDaysAgoMs = calledMs - SEVEN_DAYS_MS;

    for (const prev of callerHistory) {
      const prevMs = prev.calledAt.getTime();
      if (prevMs >= calledMs) break; // Sorted ascending; stop at current call time
      if (prev.id === call.id) continue;
      if (calledMs >= SOURCE_CUTOVER && !sourcedIds.has(prev.id)) continue;
      if (invalid(prev)) continue;
      // calls.athMultiplier is continually updated. Reading it here would
      // expose a later ATH to an earlier decision. Only captured observations
      // available before this call may contribute to caller history.
      const knownSnapshots = (snapshotsByCallId.get(prev.id) ?? [])
        .filter((snap) => snap.capturedAt.getTime() <= calledMs);
      const observedAth = knownSnapshots.reduce((max, snap) => Math.max(max, snap.athMultipleSoFar ?? 1), 1);
      const observedPeak = (peaksByCallId.get(prev.id) ?? [])
        .filter((peak) => peak.observedAt.getTime() <= calledMs)
        .reduce((max, peak) => Math.max(max, peak.athMultiplier), observedAth);
      const isHit = observedPeak >= HIT_THRESHOLD_MULTIPLIER;
      if (!isHit && calledMs - prevMs >= 86_400_000 &&
          !knownSnapshots.some(s => +s.capturedAt > prevMs && +s.capturedAt <= prevMs + 86_400_000)) continue;
      priorCalls += 1;
      if (isHit) priorHits += 1;
      priorAthSum += observedPeak;
      if (prevMs >= sevenDaysAgoMs) {
        prior7dCalls += 1;
        if (isHit) prior7dHits += 1;
      }
    }

    const raw = scan?.rawSnapshot ?? null;
    const tokenAgeSec =
      scan?.pairCreatedAt
        ? Math.max(0, (calledMs - scan.pairCreatedAt.getTime()) / 1000)
        : null;
    const mcapToLiq =
      scan && scan.liquidityUsd > 0
        ? call.entryMarketCapUsd / scan.liquidityUsd
        : null;
    const buySellRatio =
      scan && scan.buys24h + scan.sells24h > 0
        ? scan.buys24h / (scan.buys24h + scan.sells24h)
        : null;

    const unverifiedEntry = invalid(call);
    const s5m = unverifiedEntry ? undefined : snapByKey.get(`${call.id}:5m`);
    const s15m = unverifiedEntry ? undefined : snapByKey.get(`${call.id}:15m`);
    const s1h = unverifiedEntry ? undefined : snapByKey.get(`${call.id}:1h`);
    const s4h = unverifiedEntry ? undefined : snapByKey.get(`${call.id}:4h`);
    const s24h = unverifiedEntry ? undefined : snapByKey.get(`${call.id}:24h`);

    // A witnessed high is evidence immediately. An unobserved threshold
    // stays unknown until we have an actual 24h checkpoint.
    const covered = (snapshotsByCallId.get(call.id) ?? []).some(
      s => +s.capturedAt > calledMs && +s.capturedAt <= calledMs + 86_400_000,
    );
    const hit = (threshold: number) =>
      unverifiedEntry ? null : call.athMultiplier >= threshold ? 1 : s24h && covered ? 0 : null;
    const exitEfficiency =
      !unverifiedEntry && pos?.realizedMultiple !== null &&
      pos?.realizedMultiple !== undefined &&
      call.athMultiplier > 0
        ? pos.realizedMultiple / call.athMultiplier
        : null;
    const recordedPeak = unverifiedEntry ? undefined : (peaksByCallId.get(call.id) ?? [])
      .sort((a, b) => b.athMultiplier - a.athMultiplier)[0];

    rows.push({
      record_type: "call",
      call_id: call.id,
      called_at: call.calledAt.toISOString(),
      guild_id: call.guildId,
      channel_id: call.channelId,
      mint: call.mint,
      symbol: call.symbol,
      caller_id: call.callerId,
      caller_username: call.callerUsername,
      caller_certified_at_call: certificationAtCall === "certified" ? 1 : 0,
      is_first_call: call.isFirstCall ? 1 : 0,

      entry_price_usd: unverifiedEntry ? null : call.entryPriceUsd,
      entry_price_source: unverifiedEntry ? null : entryPriceSource(scan, call),
      entry_mcap_usd: unverifiedEntry ? null : call.entryMarketCapUsd,
      liquidity_usd: scan?.liquidityUsd ?? null,
      mcap_to_liq_ratio: mcapToLiq,
      vol_5m_usd: scan?.volume5mUsd ?? null,
      vol_1h_usd: scan?.volume1hUsd ?? null,
      vol_6h_usd: scan?.volume6hUsd ?? null,
      vol_24h_usd: scan?.volume24hUsd ?? null,
      chg_5m_pct: scan?.priceChange5m ?? null,
      chg_1h_pct: scan?.priceChange1h ?? null,
      chg_6h_pct: scan?.priceChange6h ?? null,
      chg_24h_pct: scan?.priceChange24h ?? null,
      buys_24h: scan?.buys24h ?? null,
      sells_24h: scan?.sells24h ?? null,
      buy_sell_ratio_24h: buySellRatio,
      top10_holder_pct: scan?.top10HolderPct ?? null,
      risk_score: scan?.riskScore ?? null,
      risk_level: scan?.riskLevel ?? null,
      risk_flags_count: scan ? scan.riskFlags.length : null,
      mint_auth_revoked: boolToInt(scan?.mintAuthorityRevoked),
      freeze_auth_revoked: boolToInt(scan?.freezeAuthorityRevoked),
      lp_burned_pct: scan?.lpBurnedPct ?? null,
      is_pump_fun: boolToInt(scan?.isPumpFun),
      token_age_sec: tokenAgeSec,
      holder_count: readNumericField(
        raw,
        ["solanaTrackerMetrics", "holderCount"],
        ["webacy", "holders"],
        ["holders"],
        ["holderCount"],
      ),
      sniper_pct: readNumericField(
        raw,
        ["solanaTrackerMetrics", "snipers", "percentage"],
        ["webacy", "snipersPct"],
        ["snipersPct"],
      ),
      bundler_pct: readNumericField(
        raw,
        ["solanaTrackerMetrics", "bundlers", "percentage"],
        ["webacy", "bundlersPct"],
        ["bundlersPct"],
      ),
      fresh_wallet_pct: readNumericField(
        raw,
        ["webacy", "freshWalletsPct"],
        ["freshWalletsPct"],
      ),
      dev_holds_pct: readNumericField(
        raw,
        ["solanaTrackerMetrics", "devPercentage"],
        ["webacy", "devHoldsPct"],
        ["devHoldsPct"],
      ),
      has_thesis: thesis ? 1 : 0,
      thesis_length: thesis ? thesis.thesis.length : 0,
      thesis_text: thesis?.thesis ?? null,

      caller_prior_calls: priorCalls,
      caller_prior_hits: priorHits,
      caller_prior_hit_rate: priorCalls > 0 ? priorHits / priorCalls : null,
      caller_prior_avg_ath: priorCalls > 0 ? priorAthSum / priorCalls : null,
      caller_prior_7d_calls: prior7dCalls,
      caller_prior_7d_hit_rate:
        prior7dCalls > 0 ? prior7dHits / prior7dCalls : null,
      smart_wallets_in_mint_5m: smartMoney?.walletsInMint5m ?? null,
      smart_wallets_in_mint_1h: smartMoney?.walletsInMint1h ?? null,
      smart_money_net_sol_1h: smartMoney?.netSol1h ?? null,

      action_taken: pos ? 1 : 0,
      position_status: pos ? pos.status : "skipped",
      wallet_address: pos?.walletAddress ?? null,
      matched_wallet_addresses: pos ? [...walletsByCallId.get(call.id)!].join(",") : null,
      trade_count_buys: pos?.numBuys ?? 0,
      trade_count_sells: pos?.numSells ?? 0,
      entry_latency_sec: pos?.entryLatencySec ?? null,
      slippage_vs_call_pct: pos?.slippageVsCallPct ?? null,
      buy_quote_usd: pos ? pos.totalBuyQuoteUsd : null,
      buy_sol: pos ? pos.totalBuySol : null,
      avg_entry_price_usd: pos?.avgEntryPriceUsd ?? null,
      avg_exit_price_usd: pos?.avgExitPriceUsd ?? null,
      hold_duration_sec: pos?.holdDurationSec ?? null,
      realized_pnl_usd: pos?.realizedPnlUsd ?? null,
      realized_pnl_sol: pos?.realizedPnlSol ?? null,
      realized_roi_pct: pos?.realizedRoiPct ?? null,
      realized_multiple: pos?.realizedMultiple ?? null,
      total_fee_lamports: pos?.totalFeeLamports ?? null,

      ret_5m_mult: s5m?.returnMultiple ?? null,
      ret_15m_mult: s15m?.returnMultiple ?? null,
      ret_1h_mult: s1h?.returnMultiple ?? null,
      ret_4h_mult: s4h?.returnMultiple ?? null,
      ret_24h_mult: s24h?.returnMultiple ?? null,
      liq_1h_usd: s1h?.liquidityUsd ?? null,
      liq_24h_usd: s24h?.liquidityUsd ?? null,
      pair_dead_1h: s1h ? (s1h.pairDead ? 1 : 0) : null,
      pair_dead_24h: s24h ? (s24h.pairDead ? 1 : 0) : null,
      ath_24h_multiplier: s24h?.athMultipleSoFar ?? null,
      outcome_24h_captured_at: s24h?.capturedAt.toISOString() ?? null,
      ath_multiplier: unverifiedEntry ? null : call.athMultiplier,
      ath_observed_at: recordedPeak?.observedAt.toISOString() ?? null,
      time_to_ath_sec: recordedPeak
        ? Math.max(0, (recordedPeak.observedAt.getTime() - calledMs) / 1000) : null,
      current_multiplier: unverifiedEntry ? null : call.currentMultiplier,
      hit_1_5x: hit(1.5),
      hit_2x: hit(2),
      hit_3x: hit(3),
      exit_efficiency: exitEfficiency,
      ...checkpointTiming(s5m, s15m, s1h, s4h),
    });
  }

  if (input.includeUncalled) {
    for (const pos of input.positions) {
      if (pos.matchedCallId !== null) continue;
      const scan = findPointInTimeScan(pos.mint, pos.firstBuyAt);
      const raw = scan?.rawSnapshot ?? null;
      const smartMoney = input.smartMoneyConfigured
        ? calculateSmartMoneyConfluence(smartSwapsByMint.get(pos.mint) ?? [], pos.firstBuyAt) : null;
      rows.push({
        record_type: "uncalled_trade",
        call_id: null,
        called_at: pos.firstBuyAt.toISOString(),
        guild_id: null,
        channel_id: null,
        mint: pos.mint,
        symbol: scan?.symbol ?? null,
        caller_id: null,
        caller_username: null,
        caller_certified_at_call: 0,
        is_first_call: null,

        entry_price_source: null,
        entry_price_usd: pos.avgEntryPriceUsd ?? scan?.priceUsd ?? null,
        entry_mcap_usd: scan?.marketCapUsd ?? null,
        liquidity_usd: scan?.liquidityUsd ?? null,
        mcap_to_liq_ratio:
          scan && scan.liquidityUsd > 0
            ? scan.marketCapUsd / scan.liquidityUsd
            : null,
        vol_5m_usd: scan?.volume5mUsd ?? null,
        vol_1h_usd: scan?.volume1hUsd ?? null,
        vol_6h_usd: scan?.volume6hUsd ?? null,
        vol_24h_usd: scan?.volume24hUsd ?? null,
        chg_5m_pct: scan?.priceChange5m ?? null,
        chg_1h_pct: scan?.priceChange1h ?? null,
        chg_6h_pct: scan?.priceChange6h ?? null,
        chg_24h_pct: scan?.priceChange24h ?? null,
        buys_24h: scan?.buys24h ?? null,
        sells_24h: scan?.sells24h ?? null,
        buy_sell_ratio_24h:
          scan && scan.buys24h + scan.sells24h > 0
            ? scan.buys24h / (scan.buys24h + scan.sells24h)
            : null,
        top10_holder_pct: scan?.top10HolderPct ?? null,
        risk_score: scan?.riskScore ?? null,
        risk_level: scan?.riskLevel ?? null,
        risk_flags_count: scan ? scan.riskFlags.length : null,
        mint_auth_revoked: boolToInt(scan?.mintAuthorityRevoked),
        freeze_auth_revoked: boolToInt(scan?.freezeAuthorityRevoked),
        lp_burned_pct: scan?.lpBurnedPct ?? null,
        is_pump_fun: boolToInt(scan?.isPumpFun),
        token_age_sec: scan?.pairCreatedAt
          ? Math.max(
              0,
              (pos.firstBuyAt.getTime() - scan.pairCreatedAt.getTime()) / 1000,
            )
          : null,
        holder_count: readNumericField(raw, ["solanaTrackerMetrics", "holderCount"], ["webacy", "holders"], ["holders"]),
        sniper_pct: readNumericField(raw, ["solanaTrackerMetrics", "snipers", "percentage"], ["webacy", "snipersPct"], ["snipersPct"]),
        bundler_pct: readNumericField(raw, ["solanaTrackerMetrics", "bundlers", "percentage"], ["webacy", "bundlersPct"], ["bundlersPct"]),
        fresh_wallet_pct: readNumericField(raw, ["webacy", "freshWalletsPct"], ["freshWalletsPct"]),
        dev_holds_pct: readNumericField(raw, ["solanaTrackerMetrics", "devPercentage"], ["webacy", "devHoldsPct"], ["devHoldsPct"]),
        has_thesis: 0,
        thesis_length: 0,
        thesis_text: null,

        caller_prior_calls: null,
        caller_prior_hits: null,
        caller_prior_hit_rate: null,
        caller_prior_avg_ath: null,
        caller_prior_7d_calls: null,
        caller_prior_7d_hit_rate: null,
        smart_wallets_in_mint_5m: smartMoney?.walletsInMint5m ?? null,
        smart_wallets_in_mint_1h: smartMoney?.walletsInMint1h ?? null,
        smart_money_net_sol_1h: smartMoney?.netSol1h ?? null,

        action_taken: 1,
        position_status: pos.status,
        wallet_address: pos.walletAddress,
        matched_wallet_addresses: pos.walletAddress,
        trade_count_buys: pos.numBuys,
        trade_count_sells: pos.numSells,
        entry_latency_sec: null,
        slippage_vs_call_pct: null,
        buy_quote_usd: pos.totalBuyQuoteUsd,
        buy_sol: pos.totalBuySol,
        avg_entry_price_usd: pos.avgEntryPriceUsd,
        avg_exit_price_usd: pos.avgExitPriceUsd,
        hold_duration_sec: pos.holdDurationSec,
        realized_pnl_usd: pos.realizedPnlUsd,
        realized_pnl_sol: pos.realizedPnlSol,
        realized_roi_pct: pos.realizedRoiPct,
        realized_multiple: pos.realizedMultiple,
        total_fee_lamports: pos.totalFeeLamports,

        ret_5m_mult: null,
        ret_15m_mult: null,
        ret_1h_mult: null,
        ret_4h_mult: null,
        ret_24h_mult: null,
        liq_1h_usd: null,
        liq_24h_usd: null,
        pair_dead_1h: null,
        pair_dead_24h: null,
        ath_24h_multiplier: null,
        outcome_24h_captured_at: null,
        ath_multiplier: null,
        ath_observed_at: null,
        time_to_ath_sec: null,
        current_multiplier: null,
        hit_1_5x: null,
        hit_2x: null,
        hit_3x: null,
        exit_efficiency: null,
        ...checkpointTiming(),
      });
    }
  }

  return rows.sort((a, b) => a.called_at.localeCompare(b.called_at));
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export function serializeDatasetToCsv(rows: RlDecisionRow[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]!) as Array<keyof RlDecisionRow>;
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function serializeDatasetToJsonl(rows: RlDecisionRow[]): string {
  if (rows.length === 0) return "";
  return `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
}

interface DatasetOptions {
  since?: Date;
  until?: Date;
  guildId?: string;
  includeUncalled?: boolean;
  limit?: number;
}

export async function loadRlDecisionDataset(options: DatasetOptions): Promise<RlDecisionRow[]> {
  return (await loadTradingCohort(options)).rows;
}

export async function loadTradingCohort(options: DatasetOptions) {
  const conditions = [];
  if (options.since) conditions.push(gte(callsTable.calledAt, options.since));
  if (options.until) conditions.push(lte(callsTable.calledAt, options.until));
  if (options.guildId) conditions.push(eq(callsTable.guildId, options.guildId));

  const callRowsQuery = db
    .select({
      call: callsTable,
      callerUsername: callersTable.username,
    })
    .from(callsTable)
    .leftJoin(callersTable, eq(callsTable.callerId, callersTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(callsTable.calledAt))
    .limit(options.limit ?? 5000);

  const [callRows, allHistory, scans, theses, snapshots, peakObservations, smartMoneySwaps, certificationEvents, trades] =
    await Promise.all([
      callRowsQuery,
      db
        .select({
          id: callsTable.id,
          callerId: callsTable.callerId,
          guildId: callsTable.guildId,
          calledAt: callsTable.calledAt,
          athMultiplier: callsTable.athMultiplier,
          mint: callsTable.mint,
          entryPriceUsd: callsTable.entryPriceUsd,
        })
        .from(callsTable),
      db.select().from(tokenScansTable),
      db.select().from(callThesesTable),
      db.select().from(callOutcomeSnapshotsTable),
      db.select().from(callPeakObservationsTable),
      db.select().from(smartMoneySwapsTable),
      db.select().from(certificationAuditLogTable),
      db
        .select()
        .from(tradingWalletTradesTable)
        .orderBy(asc(tradingWalletTradesTable.blockTime)),
    ]);

  const positions = computeWalletPositions(trades).filter((position) =>
    position.matchedCallId !== null ||
    ((!options.since || position.firstBuyAt >= options.since) &&
      (!options.until || position.firstBuyAt <= options.until)),
  );
  const calls = callRows.map((r) => ({
    ...r.call,
    callerUsername: r.callerUsername ?? null,
  }));

  const rows = buildRlDecisionDataset({
    calls,
    allCallsForHistory: allHistory,
    scans,
    theses,
    snapshots,
    peakObservations,
    smartMoneySwaps,
    smartMoneyConfigured: getConfiguredSmartMoneyWallets().length > 0,
    certificationEvents,
    positions,
    includeUncalled: options.includeUncalled ?? false,
  });
  return { rows, positions };
}
