/**
 * Fixed-Horizon Call Outcome Tracker (Counterfactual Rewards for RL/ML)
 * =====================================================================
 * Captures price, market cap, liquidity, volume, and return multiples at
 * fixed horizons (+5m, +15m, +1h, +4h, +24h) for EVERY Scanny call — both
 * taken and skipped — so decision models have unbiased counterfactual labels
 * without survivorship bias (dead/rugged pairs are recorded with pairDead=true).
 */

import { and, gte, inArray, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callOutcomeSnapshotsTable,
  callsTable,
} from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";

export type OutcomeHorizon = "5m" | "15m" | "1h" | "4h" | "24h";

export interface HorizonSpec {
  name: OutcomeHorizon;
  offsetSec: number;
  /** Maximum acceptable capture lag so stale restarts don't pollute short-horizon labels. */
  maxLagSec: number;
}

export const OUTCOME_HORIZONS: readonly HorizonSpec[] = [
  { name: "5m", offsetSec: 5 * 60, maxLagSec: 10 * 60 },
  { name: "15m", offsetSec: 15 * 60, maxLagSec: 20 * 60 },
  { name: "1h", offsetSec: 60 * 60, maxLagSec: 60 * 60 },
  { name: "4h", offsetSec: 4 * 60 * 60, maxLagSec: 2 * 60 * 60 },
  { name: "24h", offsetSec: 24 * 60 * 60, maxLagSec: 6 * 60 * 60 },
] as const;

const POLL_INTERVAL_MS = 60_000;
const LOOKBACK_WINDOW_MS = 32 * 60 * 60 * 1000; // Covers 24h + 6h lag window
const DEXSCREENER_BATCH_SIZE = 30;

export interface DueHorizonTask {
  callId: number;
  mint: string;
  entryPriceUsd: number;
  entryMarketCapUsd: number;
  athPriceUsd: number;
  athMarketCapUsd: number;
  athMultiplier: number;
  horizon: OutcomeHorizon;
  targetAt: Date;
  captureLagSec: number;
}

export interface TokenMarketQuote {
  mint: string;
  priceUsd: number;
  marketCapUsd: number | null;
  liquidityUsd: number;
  volume5mUsd: number | null;
  volume1hUsd: number | null;
}

let trackerTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;

/**
 * Pure scheduler that identifies which `(callId, horizon)` checkpoints are due
 * right now and still within their freshness window.
 */
export function selectDueCallHorizons(
  calls: Array<{
    id: number;
    mint: string;
    calledAt: Date;
    entryPriceUsd: number;
    entryMarketCapUsd: number;
    athPriceUsd: number;
    athMarketCapUsd: number;
    athMultiplier: number;
  }>,
  existingKeys: ReadonlySet<string>,
  now = new Date(),
): DueHorizonTask[] {
  const nowMs = now.getTime();
  const due: DueHorizonTask[] = [];

  for (const call of calls) {
    const calledMs = call.calledAt.getTime();
    for (const spec of OUTCOME_HORIZONS) {
      const key = `${call.id}:${spec.name}`;
      if (existingKeys.has(key)) continue;

      const targetMs = calledMs + spec.offsetSec * 1000;
      const lagSec = (nowMs - targetMs) / 1000;
      if (lagSec < 0 || lagSec > spec.maxLagSec) continue;

      due.push({
        callId: call.id,
        mint: call.mint,
        entryPriceUsd: call.entryPriceUsd,
        entryMarketCapUsd: call.entryMarketCapUsd,
        athPriceUsd: call.athPriceUsd,
        athMarketCapUsd: call.athMarketCapUsd,
        athMultiplier: call.athMultiplier,
        horizon: spec.name,
        targetAt: new Date(targetMs),
        captureLagSec: lagSec,
      });
    }
  }

  return due;
}

type DexScreenerPair = {
  chainId?: string;
  baseToken?: { address?: string };
  priceUsd?: string;
  marketCap?: number;
  fdv?: number;
  liquidity?: { usd?: number };
  volume?: { m5?: number; h1?: number };
};

/**
 * Fetches latest quotes for up to 30 Solana mints per request via DexScreener's
 * batch tokens endpoint, picking the highest-liquidity Solana pair per mint.
 */
export async function fetchBatchTokenQuotes(
  mints: string[],
): Promise<Map<string, TokenMarketQuote>> {
  const unique = Array.from(new Set(mints.filter(Boolean)));
  const quotes = new Map<string, TokenMarketQuote>();

  for (let i = 0; i < unique.length; i += DEXSCREENER_BATCH_SIZE) {
    const chunk = unique.slice(i, i + DEXSCREENER_BATCH_SIZE);
    const url = `https://api.dexscreener.com/tokens/v1/solana/${chunk.map(encodeURIComponent).join(",")}`;
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`DexScreener batch endpoint returned HTTP ${response.status}`);
    }
    const pairs = (await response.json()) as DexScreenerPair[];
    if (!Array.isArray(pairs)) continue;

    for (const pair of pairs) {
      if (pair.chainId !== "solana") continue;
      const mint = pair.baseToken?.address;
      if (!mint) continue;

      const priceUsd = Number(pair.priceUsd);
      if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;

      const liquidityUsd =
        typeof pair.liquidity?.usd === "number" &&
        Number.isFinite(pair.liquidity.usd)
          ? pair.liquidity.usd
          : 0;
      const existing = quotes.get(mint);
      if (existing && existing.liquidityUsd >= liquidityUsd) continue;

      const rawMcap =
        typeof pair.marketCap === "number" && pair.marketCap > 0
          ? pair.marketCap
          : typeof pair.fdv === "number" && pair.fdv > 0
            ? pair.fdv
            : null;

      quotes.set(mint, {
        mint,
        priceUsd,
        marketCapUsd: rawMcap,
        liquidityUsd,
        volume5mUsd:
          typeof pair.volume?.m5 === "number" ? pair.volume.m5 : null,
        volume1hUsd:
          typeof pair.volume?.h1 === "number" ? pair.volume.h1 : null,
      });
    }
  }

  return quotes;
}

export async function pollCallOutcomesOnce(now = new Date()): Promise<{
  snapshotsRecorded: number;
  callsChecked: number;
}> {
  if (pollInFlight) return { snapshotsRecorded: 0, callsChecked: 0 };
  pollInFlight = true;

  try {
    const windowStart = new Date(now.getTime() - LOOKBACK_WINDOW_MS);
    const recentCalls = await db
      .select({
        id: callsTable.id,
        mint: callsTable.mint,
        calledAt: callsTable.calledAt,
        entryPriceUsd: callsTable.entryPriceUsd,
        entryMarketCapUsd: callsTable.entryMarketCapUsd,
        athPriceUsd: callsTable.athPriceUsd,
        athMarketCapUsd: callsTable.athMarketCapUsd,
        athMultiplier: callsTable.athMultiplier,
      })
      .from(callsTable)
      .where(gte(callsTable.calledAt, windowStart));

    if (recentCalls.length === 0) {
      recordOperationSignal("callOutcomeTracker", true);
      return { snapshotsRecorded: 0, callsChecked: 0 };
    }

    const callIds = recentCalls.map((c) => c.id);
    const existingRows = await db
      .select({
        callId: callOutcomeSnapshotsTable.callId,
        horizon: callOutcomeSnapshotsTable.horizon,
      })
      .from(callOutcomeSnapshotsTable)
      .where(inArray(callOutcomeSnapshotsTable.callId, callIds));

    const existingKeys = new Set(
      existingRows.map((row) => `${row.callId}:${row.horizon}`),
    );
    const due = selectDueCallHorizons(recentCalls, existingKeys, now);

    if (due.length === 0) {
      recordOperationSignal("callOutcomeTracker", true);
      return { snapshotsRecorded: 0, callsChecked: recentCalls.length };
    }

    const quotes = await fetchBatchTokenQuotes(due.map((task) => task.mint));
    let snapshotsRecorded = 0;
    const refreshedCallIds = new Set<number>();

    for (const task of due) {
      const quote = quotes.get(task.mint);
      const pairDead = !quote || quote.priceUsd <= 0 || quote.liquidityUsd <= 0;

      const priceUsd = pairDead ? null : quote.priceUsd;
      const returnMultiple = pairDead
        ? 0
        : task.entryPriceUsd > 0
          ? quote.priceUsd / task.entryPriceUsd
          : null;
      const returnPct =
        returnMultiple !== null ? (returnMultiple - 1) * 100 : null;
      const marketCapUsd = pairDead
        ? 0
        : quote.marketCapUsd ??
          (returnMultiple !== null && task.entryMarketCapUsd > 0
            ? task.entryMarketCapUsd * returnMultiple
            : null);

      const nextAthPrice =
        !pairDead && quote.priceUsd > task.athPriceUsd
          ? quote.priceUsd
          : task.athPriceUsd;
      const nextAthMcap =
        !pairDead &&
        marketCapUsd !== null &&
        marketCapUsd > task.athMarketCapUsd
          ? marketCapUsd
          : task.athMarketCapUsd;
      const nextAthMult =
        task.entryPriceUsd > 0 && nextAthPrice > 0
          ? Math.max(task.athMultiplier, nextAthPrice / task.entryPriceUsd)
          : task.athMultiplier;

      const inserted = await db
        .insert(callOutcomeSnapshotsTable)
        .values({
          callId: task.callId,
          mint: task.mint,
          horizon: task.horizon,
          targetAt: task.targetAt,
          capturedAt: now,
          captureLagSec: task.captureLagSec,
          priceUsd,
          marketCapUsd,
          liquidityUsd: pairDead ? 0 : quote.liquidityUsd,
          volume5mUsd: pairDead ? 0 : quote.volume5mUsd,
          volume1hUsd: pairDead ? 0 : quote.volume1hUsd,
          returnMultiple,
          returnPct,
          athMultipleSoFar: nextAthMult,
          pairDead,
        })
        .onConflictDoNothing()
        .returning({ id: callOutcomeSnapshotsTable.id });

      if (inserted.length > 0) {
        snapshotsRecorded += 1;
      }

      // Keep parent call row's live price & ATH fresh at the same time
      if (
        !pairDead &&
        quote &&
        returnMultiple !== null &&
        !refreshedCallIds.has(task.callId)
      ) {
        refreshedCallIds.add(task.callId);
        await db
          .update(callsTable)
          .set({
            currentPriceUsd: quote.priceUsd,
            currentMarketCapUsd: marketCapUsd ?? task.entryMarketCapUsd * returnMultiple,
            currentMultiplier: returnMultiple,
            netReturnPct: (returnMultiple - 1) * 100,
            athPriceUsd: nextAthPrice,
            athMarketCapUsd: nextAthMcap,
            athMultiplier: nextAthMult,
            lastUpdatedAt: now,
          })
          .where(and(eq(callsTable.id, task.callId)));
      }
    }

    recordOperationSignal("callOutcomeTracker", true);
    if (snapshotsRecorded > 0) {
      logger.info(
        { snapshotsRecorded, callsChecked: recentCalls.length },
        "Captured fixed-horizon call outcome snapshots",
      );
    }
    return { snapshotsRecorded, callsChecked: recentCalls.length };
  } catch (err) {
    recordOperationSignal(
      "callOutcomeTracker",
      false,
      "Call outcome tracker polling failed.",
    );
    logger.warn({ err }, "Call outcome tracker poll failed");
    throw err;
  } finally {
    pollInFlight = false;
  }
}

export function startCallOutcomeTracker(): void {
  if (trackerTimer) return;
  logger.info("Starting fixed-horizon call outcome tracker");
  void pollCallOutcomesOnce().catch(() => {});
  trackerTimer = setInterval(() => {
    void pollCallOutcomesOnce().catch(() => {});
  }, POLL_INTERVAL_MS);
  trackerTimer.unref?.();
}

export function stopCallOutcomeTracker(): void {
  if (!trackerTimer) return;
  clearInterval(trackerTimer);
  trackerTimer = null;
}
