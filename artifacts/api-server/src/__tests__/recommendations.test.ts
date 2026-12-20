import { describe, expect, it } from "vitest";
import type { LeaderboardEntry } from "../services/certificationEngine";
import {
  buildBuyCallRecommendations,
  selectMonetizationCandidates,
  type RecommendationCallInput,
  type RecommendationScanInput,
} from "../services/recommendations";

function callerEntry({
  profileId,
  callerId = profileId,
  guildId = "guild-1",
  status = "certified",
  hitRatePct,
  totalCalls = 12,
}: {
  profileId: number;
  callerId?: number;
  guildId?: string;
  status?: string;
  hitRatePct: number;
  totalCalls?: number;
}): LeaderboardEntry {
  const evaluation = {
    totalCallsCount: totalCalls,
    positiveCallsCount: Math.round((hitRatePct / 100) * totalCalls),
    hitRatePct,
    aggregateReturnPct: 20,
    avgReturnPct: 2,
    avgMultiplier: 1.2,
    avgAthMultiplier: 2,
    bestAthMultiplier: 4,
    meetsCallCount: totalCalls >= 10,
    meetsHitRate: hitRatePct >= 60,
    meetsAllAutomatedCriteria: totalCalls >= 10 && hitRatePct >= 60,
    failureReasons: [],
  };
  return {
    rank: profileId,
    caller: {
      id: profileId,
      callerId,
      guildId,
      username: `caller${profileId}`,
      displayName: `Caller ${profileId}`,
      certificationStatus: status as "certified" | "eligible",
    } as LeaderboardEntry["caller"],
    totalCalls,
    allTimeCalls: totalCalls,
    hitRatePct,
    aggregateReturnPct: 20,
    avgMultiplier: 1.2,
    avgAthMultiplier: 2,
    bestAthMultiplier: 4,
    certification: evaluation,
  };
}

function call({
  id,
  mint = `mint-${id}`,
  callerId,
  guildId = "guild-1",
  calledAt = "2026-06-20T12:00:00.000Z",
}: {
  id: number;
  mint?: string;
  callerId: number;
  guildId?: string;
  calledAt?: string;
}): RecommendationCallInput {
  return {
    id,
    mint,
    symbol: `T${id}`,
    name: `Token ${id}`,
    guildId,
    channelId: "channel-1",
    calledAt,
    currentMarketCapUsd: 50_000,
    currentMultiplier: 1.2,
    netReturnPct: 20,
    callerId,
  };
}

function scan({
  mint,
  riskLevel,
  liquidityUsd,
  scannedAt = "2026-06-20T12:05:00.000Z",
}: {
  mint: string;
  riskLevel: string;
  liquidityUsd: number;
  scannedAt?: string;
}): RecommendationScanInput {
  return {
    mint,
    scannedAt,
    riskLevel,
    riskScore: 20,
    liquidityUsd,
    riskFlags: [],
  };
}

describe("admin recommendation queues", () => {
  it("lists only eligible, non-certified callers for manual qualification", () => {
    const eligible = callerEntry({ profileId: 1, status: "eligible", hitRatePct: 70 });
    const certified = callerEntry({ profileId: 2, status: "certified", hitRatePct: 90 });
    const unqualified = callerEntry({ profileId: 3, status: "unqualified", hitRatePct: 50 });

    expect(selectMonetizationCandidates([certified, eligible, unqualified])).toEqual([
      eligible,
    ]);
  });

  it("keeps buy recommendations private to recent calls from certified callers", () => {
    const now = new Date("2026-06-20T13:00:00.000Z");
    const callers = [
      callerEntry({ profileId: 1, callerId: 101, status: "certified", hitRatePct: 80 }),
      callerEntry({ profileId: 2, callerId: 102, status: "eligible", hitRatePct: 95 }),
    ];
    const recommendations = buildBuyCallRecommendations(
      [
        call({ id: 1, callerId: 101 }),
        call({ id: 2, callerId: 102 }),
        call({ id: 3, callerId: 101, calledAt: "2026-06-19T12:00:00.000Z" }),
      ],
      callers,
      [],
      now,
    );

    expect(recommendations.map((item) => item.id)).toEqual([1]);
  });

  it("prefers stronger caller history, then lower scan risk and better liquidity", () => {
    const now = new Date("2026-06-20T13:00:00.000Z");
    const callers = [
      callerEntry({ profileId: 1, callerId: 101, hitRatePct: 80 }),
      callerEntry({ profileId: 2, callerId: 102, hitRatePct: 80 }),
      callerEntry({ profileId: 3, callerId: 103, hitRatePct: 90 }),
    ];
    const calls = [
      call({ id: 1, callerId: 101, mint: "high-risk" }),
      call({ id: 2, callerId: 102, mint: "low-risk" }),
      call({ id: 3, callerId: 103, mint: "high-hit-rate" }),
    ];
    const scans = [
      scan({ mint: "high-risk", riskLevel: "high", liquidityUsd: 500_000 }),
      scan({ mint: "low-risk", riskLevel: "low", liquidityUsd: 10_000 }),
      scan({ mint: "high-hit-rate", riskLevel: "critical", liquidityUsd: 500_000 }),
    ];

    expect(
      buildBuyCallRecommendations(calls, callers, scans, now).map((item) => item.id),
    ).toEqual([3, 2, 1]);
  });

  it("uses the freshest post-call scan and keeps one current call per token and group", () => {
    const now = new Date("2026-06-20T13:00:00.000Z");
    const caller = callerEntry({ profileId: 1, callerId: 101, hitRatePct: 75 });
    const recommendations = buildBuyCallRecommendations(
      [
        call({ id: 2, callerId: 101, mint: "mint-1", calledAt: "2026-06-20T12:30:00.000Z" }),
        call({ id: 1, callerId: 101, mint: "mint-1", calledAt: "2026-06-20T12:00:00.000Z" }),
      ],
      [caller],
      [
        scan({ mint: "mint-1", riskLevel: "low", liquidityUsd: 1, scannedAt: "2026-06-20T12:15:00.000Z" }),
        scan({ mint: "mint-1", riskLevel: "medium", liquidityUsd: 2, scannedAt: "2026-06-20T12:45:00.000Z" }),
      ],
      now,
    );

    expect(recommendations).toHaveLength(1);
    expect(recommendations[0]?.id).toBe(2);
    expect(recommendations[0]?.scan?.riskLevel).toBe("medium");
  });
});
