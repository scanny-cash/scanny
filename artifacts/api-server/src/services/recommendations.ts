import type { LeaderboardEntry } from "./certificationEngine";

const CALL_RECOMMENDATION_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_CALL_RECOMMENDATIONS = 20;
const RISK_ORDER: Record<string, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export interface RecommendationCallInput {
  id: number;
  mint: string;
  symbol: string;
  name: string;
  guildId: string;
  channelId: string;
  calledAt: Date | string;
  currentMarketCapUsd: number;
  currentMultiplier: number;
  netReturnPct: number;
  callerId: number;
}

export interface RecommendationScanInput {
  mint: string;
  scannedAt: Date | string;
  riskLevel: string;
  riskScore: number | null;
  liquidityUsd: number;
  riskFlags: string[];
}

export interface BuyCallRecommendation {
  id: number;
  mint: string;
  symbol: string;
  name: string;
  guildId: string;
  channelId: string;
  calledAt: string;
  currentMarketCapUsd: number;
  currentMultiplier: number;
  netReturnPct: number;
  caller: {
    profileId: number;
    username: string;
    displayName: string;
    hitRatePct: number;
    allTimeCalls: number;
  };
  scan: {
    riskLevel: string;
    riskScore: number | null;
    liquidityUsd: number;
    riskFlags: string[];
    scannedAt: string;
  } | null;
}

function asTime(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

export function selectMonetizationCandidates(
  entries: LeaderboardEntry[],
): LeaderboardEntry[] {
  return entries
    .filter((entry) => entry.caller.certificationStatus === "eligible")
    .slice(0, MAX_CALL_RECOMMENDATIONS);
}

export function buildBuyCallRecommendations(
  calls: RecommendationCallInput[],
  callers: LeaderboardEntry[],
  scans: RecommendationScanInput[],
  now = new Date(),
): BuyCallRecommendation[] {
  const cutoff = now.getTime() - CALL_RECOMMENDATION_WINDOW_MS;
  const callerByGroup = new Map(
    callers.map((entry) => [
      `${entry.caller.guildId}\u0000${entry.caller.callerId}`,
      entry,
    ]),
  );
  const scanByMint = new Map<string, RecommendationScanInput[]>();
  for (const scan of scans) {
    const matching = scanByMint.get(scan.mint) ?? [];
    matching.push(scan);
    scanByMint.set(scan.mint, matching);
  }

  const latestCallByGroupMint = new Map<string, {
    call: RecommendationCallInput;
    caller: LeaderboardEntry;
  }>();
  for (const call of calls) {
    const calledAt = asTime(call.calledAt);
    if (!Number.isFinite(calledAt) || calledAt < cutoff || calledAt > now.getTime()) {
      continue;
    }
    const caller = callers.length
      ? callerByGroup.get(`${call.guildId}\u0000${call.callerId}`)
      : undefined;
    if (!caller || caller.caller.certificationStatus !== "certified") continue;

    const key = `${call.guildId}\u0000${call.mint}`;
    const current = latestCallByGroupMint.get(key);
    if (!current || calledAt > asTime(current.call.calledAt)) {
      latestCallByGroupMint.set(key, { call, caller });
    }
  }

  const recommendations = [...latestCallByGroupMint.values()].map(
    ({ call, caller }): BuyCallRecommendation => {
      const calledAtMs = asTime(call.calledAt);
      const scan = (scanByMint.get(call.mint) ?? [])
        .filter((candidate) => asTime(candidate.scannedAt) >= calledAtMs)
        .sort((a, b) => asTime(b.scannedAt) - asTime(a.scannedAt))[0];

      return {
        id: call.id,
        mint: call.mint,
        symbol: call.symbol,
        name: call.name,
        guildId: call.guildId,
        channelId: call.channelId,
        calledAt: new Date(calledAtMs).toISOString(),
        currentMarketCapUsd: call.currentMarketCapUsd,
        currentMultiplier: call.currentMultiplier,
        netReturnPct: call.netReturnPct,
        caller: {
          profileId: caller.caller.id,
          username: caller.caller.username,
          displayName: caller.caller.displayName,
          hitRatePct: caller.certification.hitRatePct,
          allTimeCalls: caller.certification.totalCallsCount,
        },
        scan: scan
          ? {
              riskLevel: scan.riskLevel,
              riskScore: scan.riskScore,
              liquidityUsd: scan.liquidityUsd,
              riskFlags: scan.riskFlags,
              scannedAt: new Date(asTime(scan.scannedAt)).toISOString(),
            }
          : null,
      };
    },
  );

  return recommendations
    .sort((a, b) => {
      if (a.caller.hitRatePct !== b.caller.hitRatePct) {
        return b.caller.hitRatePct - a.caller.hitRatePct;
      }
      const riskA = RISK_ORDER[a.scan?.riskLevel.toLowerCase() ?? ""] ?? 4;
      const riskB = RISK_ORDER[b.scan?.riskLevel.toLowerCase() ?? ""] ?? 4;
      if (riskA !== riskB) return riskA - riskB;
      const liquidityA = a.scan?.liquidityUsd ?? 0;
      const liquidityB = b.scan?.liquidityUsd ?? 0;
      if (liquidityA !== liquidityB) return liquidityB - liquidityA;
      return asTime(b.calledAt) - asTime(a.calledAt);
    })
    .slice(0, MAX_CALL_RECOMMENDATIONS);
}
