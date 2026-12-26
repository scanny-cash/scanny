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
  callerGroupProfilesTable,
  callOutcomeSnapshotsTable,
  callPeakObservationsTable,
  callsTable,
} from "@workspace/db/schema";
import { logger } from "../lib/logger";
import {
  CERTIFICATION_RULES,
  syncCallerEligibility,
} from "./certificationEngine";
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
export const LIVE_ATH_REFRESH_WINDOW_MS = 24 * 60 * 60 * 1000; // Refresh ATH every 60s for calls <24h old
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
  callersSynced: number;
  callersAutoCertified: number;
}> {
  if (pollInFlight) {
    return {
      snapshotsRecorded: 0,
      callsChecked: 0,
      callersSynced: 0,
      callersAutoCertified: 0,
    };
  }
  pollInFlight = true;

  try {
    const windowStart = new Date(now.getTime() - LOOKBACK_WINDOW_MS);
    const liveRefreshCutoffMs = now.getTime() - LIVE_ATH_REFRESH_WINDOW_MS;
    const recentCalls = await db
      .select({
        id: callsTable.id,
        callerId: callsTable.callerId,
        guildId: callsTable.guildId,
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
      return {
        snapshotsRecorded: 0,
        callsChecked: 0,
        callersSynced: 0,
        callersAutoCertified: 0,
      };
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
    const activeAthCalls = recentCalls.filter(
      (call) => call.calledAt.getTime() >= liveRefreshCutoffMs,
    );

    const mintsToFetch = [
      ...due.map((task) => task.mint),
      ...activeAthCalls.map((call) => call.mint),
    ];

    if (mintsToFetch.length === 0) {
      recordOperationSignal("callOutcomeTracker", true);
      return {
        snapshotsRecorded: 0,
        callsChecked: recentCalls.length,
        callersSynced: 0,
        callersAutoCertified: 0,
      };
    }

    const quotes = await fetchBatchTokenQuotes(mintsToFetch);
    let snapshotsRecorded = 0;
    const refreshedCallIds = new Set<number>();
    const callersToSync = new Map<
      string,
      { callerId: number; guildId: string }
    >();

    const updateCallPeak = async (call: {
      id: number;
      callerId: number;
      guildId: string;
      mint: string;
      entryPriceUsd: number;
      entryMarketCapUsd: number;
      athPriceUsd: number;
      athMarketCapUsd: number;
      athMultiplier: number;
    }) => {
      if (refreshedCallIds.has(call.id)) return;
      const quote = quotes.get(call.mint);
      if (!quote || quote.priceUsd <= 0 || quote.liquidityUsd <= 0) return;
      if (call.entryPriceUsd <= 0) return;

      refreshedCallIds.add(call.id);
      const returnMultiple = quote.priceUsd / call.entryPriceUsd;
      const marketCapUsd =
        quote.marketCapUsd ??
        (call.entryMarketCapUsd > 0
          ? call.entryMarketCapUsd * returnMultiple
          : 0);
      const nextAthPrice = Math.max(call.athPriceUsd, quote.priceUsd);
      const nextAthMcap = Math.max(call.athMarketCapUsd, marketCapUsd);
      const priceAthMult = nextAthPrice / call.entryPriceUsd;
      const mcapAthMult =
        call.entryMarketCapUsd > 0 ? nextAthMcap / call.entryMarketCapUsd : 0;
      const nextAthMult = Math.max(
        call.athMultiplier,
        priceAthMult,
        mcapAthMult,
      );

      await db
        .update(callsTable)
        .set({
          currentPriceUsd: quote.priceUsd,
          currentMarketCapUsd: marketCapUsd,
          currentMultiplier: returnMultiple,
          netReturnPct: (returnMultiple - 1) * 100,
          athPriceUsd: nextAthPrice,
          athMarketCapUsd: nextAthMcap,
          athMultiplier: nextAthMult,
          lastUpdatedAt: now,
        })
        .where(eq(callsTable.id, call.id));

      if (nextAthMult > call.athMultiplier + 1e-9) {
        await db.insert(callPeakObservationsTable).values({
          callId: call.id, observedAt: now, priceUsd: quote.priceUsd,
          marketCapUsd, athMultiplier: nextAthMult,
        });
      }

      // Trigger background eligibility check whenever a call crosses the 1.5x hit threshold
      const crossedHitGate =
        call.athMultiplier < CERTIFICATION_RULES.MIN_NET_POSITIVE_MULTIPLIER &&
        nextAthMult >= CERTIFICATION_RULES.MIN_NET_POSITIVE_MULTIPLIER;
      if (crossedHitGate) {
        callersToSync.set(`${call.callerId}:${call.guildId}`, {
          callerId: call.callerId,
          guildId: call.guildId,
        });
      }
    };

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

      const parentCall = recentCalls.find((c) => c.id === task.callId);
      if (parentCall) {
        await updateCallPeak(parentCall);
      }
    }

    // Also keep live ATH fresh for all calls in the last 24h so newly hitting calls
    // trigger monetization checks within 60 seconds without waiting for /pnl.
    for (const call of activeAthCalls) {
      await updateCallPeak(call);
    }

    let callersSynced = 0;
    let callersAutoCertified = 0;
    for (const target of callersToSync.values()) {
      try {
        const [profile] = await db
          .select({ id: callerGroupProfilesTable.id })
          .from(callerGroupProfilesTable)
          .where(
            and(
              eq(callerGroupProfilesTable.callerId, target.callerId),
              eq(callerGroupProfilesTable.guildId, target.guildId),
            ),
          )
          .limit(1);
        if (!profile) continue;
        const result = await syncCallerEligibility(profile.id);
        callersSynced += 1;
        if (result.autoCertified) {
          callersAutoCertified += 1;
          logger.info(
            {
              callerId: target.callerId,
              guildId: target.guildId,
              profileId: profile.id,
            },
            "Background tracker auto-certified caller after call crossed 1.5x",
          );
        }
      } catch (syncErr) {
        logger.warn(
          {
            err: syncErr,
            callerId: target.callerId,
            guildId: target.guildId,
          },
          "Background caller eligibility sync failed",
        );
      }
    }

    recordOperationSignal("callOutcomeTracker", true);
    if (snapshotsRecorded > 0 || callersAutoCertified > 0) {
      logger.info(
        {
          snapshotsRecorded,
          callsChecked: recentCalls.length,
          callersSynced,
          callersAutoCertified,
        },
        "Captured fixed-horizon call outcome snapshots",
      );
    }
    return {
      snapshotsRecorded,
      callsChecked: recentCalls.length,
      callersSynced,
      callersAutoCertified,
    };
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
