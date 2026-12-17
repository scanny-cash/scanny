import { db } from "@workspace/db";
import {
  callersTable,
  callsTable,
  certificationAuditLogTable,
  type Call,
  type Caller,
} from "@workspace/db/schema";
import { eq, desc } from "drizzle-orm";

export const CERTIFICATION_RULES = {
  MIN_QUALIFYING_CALLS: 30,
  MIN_CALL_AGE_HOURS: 24,
  WINDOW_DAYS: 30,
  MIN_HIT_RATE_PCT: 60,
  MIN_AGGREGATE_RETURN_PCT: 0, // strictly greater than 0
} as const;

export interface CallMetricInput {
  id?: number;
  calledAt: Date | string;
  netReturnPct: number;
  currentMultiplier: number;
  athMultiplier: number;
}

export interface CallerCertificationEvaluation {
  totalCallsInWindow: number;
  qualifyingCallsCount: number;
  pendingAgeCallsCount: number;
  positiveCallsCount: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  meetsCallCount: boolean;
  meetsHitRate: boolean;
  meetsAggregateReturn: boolean;
  meetsAllAutomatedCriteria: boolean;
  failureReasons: string[];
}

export function evaluateCallerCertification(
  calls: CallMetricInput[],
  now: Date = new Date(),
): CallerCertificationEvaluation {
  const nowMs = now.getTime();
  const windowStartMs =
    nowMs - CERTIFICATION_RULES.WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const minAgeCutoffMs =
    nowMs - CERTIFICATION_RULES.MIN_CALL_AGE_HOURS * 60 * 60 * 1000;

  const callsInWindow = calls.filter((c) => {
    const t = new Date(c.calledAt).getTime();
    return t >= windowStartMs && t <= nowMs;
  });

  const qualifying = callsInWindow.filter(
    (c) => new Date(c.calledAt).getTime() <= minAgeCutoffMs,
  );
  const pendingAgeCallsCount = callsInWindow.length - qualifying.length;

  const qualifyingCallsCount = qualifying.length;
  const positiveCallsCount = qualifying.filter((c) => c.netReturnPct > 0).length;

  const hitRatePct =
    qualifyingCallsCount > 0
      ? Number(((positiveCallsCount / qualifyingCallsCount) * 100).toFixed(2))
      : 0;

  const aggregateReturnPct = Number(
    qualifying.reduce((acc, c) => acc + c.netReturnPct, 0).toFixed(2),
  );

  const avgReturnPct =
    qualifyingCallsCount > 0
      ? Number((aggregateReturnPct / qualifyingCallsCount).toFixed(2))
      : 0;

  const avgMultiplier =
    qualifyingCallsCount > 0
      ? Number(
          (
            qualifying.reduce((acc, c) => acc + c.currentMultiplier, 0) /
            qualifyingCallsCount
          ).toFixed(2),
        )
      : 0;

  const avgAthMultiplier =
    qualifyingCallsCount > 0
      ? Number(
          (
            qualifying.reduce((acc, c) => acc + c.athMultiplier, 0) /
            qualifyingCallsCount
          ).toFixed(2),
        )
      : 0;

  const bestAthMultiplier =
    qualifying.length > 0
      ? Number(Math.max(...qualifying.map((c) => c.athMultiplier)).toFixed(2))
      : 0;

  const meetsCallCount =
    qualifyingCallsCount >= CERTIFICATION_RULES.MIN_QUALIFYING_CALLS;
  const meetsHitRate = hitRatePct >= CERTIFICATION_RULES.MIN_HIT_RATE_PCT;
  const meetsAggregateReturn =
    aggregateReturnPct > CERTIFICATION_RULES.MIN_AGGREGATE_RETURN_PCT;

  const failureReasons: string[] = [];
  if (!meetsCallCount) {
    failureReasons.push(
      `Needs ${CERTIFICATION_RULES.MIN_QUALIFYING_CALLS} calls aged >=24h in 30d (has ${qualifyingCallsCount})`,
    );
  }
  if (!meetsHitRate) {
    failureReasons.push(
      `Needs >=${CERTIFICATION_RULES.MIN_HIT_RATE_PCT}% net-positive hit rate (has ${hitRatePct}%)`,
    );
  }
  if (!meetsAggregateReturn) {
    failureReasons.push(
      `Needs positive aggregate return (>0%, has ${aggregateReturnPct}%)`,
    );
  }

  return {
    totalCallsInWindow: callsInWindow.length,
    qualifyingCallsCount,
    pendingAgeCallsCount,
    positiveCallsCount,
    hitRatePct,
    aggregateReturnPct,
    avgReturnPct,
    avgMultiplier,
    avgAthMultiplier,
    bestAthMultiplier,
    meetsCallCount,
    meetsHitRate,
    meetsAggregateReturn,
    meetsAllAutomatedCriteria:
      meetsCallCount && meetsHitRate && meetsAggregateReturn,
    failureReasons,
  };
}

export interface LeaderboardEntry {
  rank: number;
  caller: Caller;
  totalCalls: number;
  qualifyingCalls: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  certification: CallerCertificationEvaluation;
}

export function buildLeaderboard(
  callersWithCalls: Array<{ caller: Caller; calls: Call[] }>,
  options: {
    timeframe?: "7d" | "30d" | "all";
    sortBy?: "hitRate" | "aggregateReturn" | "avgAth" | "calls";
    certifiedOnly?: boolean;
    now?: Date;
  } = {},
): LeaderboardEntry[] {
  const now = options.now ?? new Date();
  const timeframe = options.timeframe ?? "30d";
  const sortBy = options.sortBy ?? "hitRate";

  const cutoffMs =
    timeframe === "7d"
      ? now.getTime() - 7 * 24 * 60 * 60 * 1000
      : timeframe === "30d"
        ? now.getTime() - 30 * 24 * 60 * 60 * 1000
        : 0;

  const entries: LeaderboardEntry[] = callersWithCalls
    .filter(
      ({ caller }) =>
        !options.certifiedOnly || caller.certificationStatus === "certified",
    )
    .map(({ caller, calls }) => {
      const certification = evaluateCallerCertification(calls, now);
      const scopedCalls =
        cutoffMs > 0
          ? calls.filter((c) => new Date(c.calledAt).getTime() >= cutoffMs)
          : calls;

      const totalCalls = scopedCalls.length;
      const positive = scopedCalls.filter((c) => c.netReturnPct > 0).length;
      const hitRatePct =
        totalCalls > 0
          ? Number(((positive / totalCalls) * 100).toFixed(2))
          : 0;
      const aggregateReturnPct = Number(
        scopedCalls.reduce((acc, c) => acc + c.netReturnPct, 0).toFixed(2),
      );
      const avgMultiplier =
        totalCalls > 0
          ? Number(
              (
                scopedCalls.reduce((acc, c) => acc + c.currentMultiplier, 0) /
                totalCalls
              ).toFixed(2),
            )
          : 0;
      const avgAthMultiplier =
        totalCalls > 0
          ? Number(
              (
                scopedCalls.reduce((acc, c) => acc + c.athMultiplier, 0) /
                totalCalls
              ).toFixed(2),
            )
          : 0;
      const bestAthMultiplier =
        totalCalls > 0
          ? Number(
              Math.max(...scopedCalls.map((c) => c.athMultiplier)).toFixed(2),
            )
          : 0;

      return {
        rank: 0,
        caller,
        totalCalls,
        qualifyingCalls: certification.qualifyingCallsCount,
        hitRatePct,
        aggregateReturnPct,
        avgMultiplier,
        avgAthMultiplier,
        bestAthMultiplier,
        certification,
      };
    });

  entries.sort((a, b) => {
    if (sortBy === "aggregateReturn") {
      return b.aggregateReturnPct - a.aggregateReturnPct || b.hitRatePct - a.hitRatePct;
    }
    if (sortBy === "avgAth") {
      return b.avgAthMultiplier - a.avgAthMultiplier || b.hitRatePct - a.hitRatePct;
    }
    if (sortBy === "calls") {
      return b.totalCalls - a.totalCalls || b.hitRatePct - a.hitRatePct;
    }
    return (
      b.hitRatePct - a.hitRatePct ||
      b.aggregateReturnPct - a.aggregateReturnPct ||
      b.totalCalls - a.totalCalls
    );
  });

  return entries.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}

export async function syncCallerEligibility(callerId: number): Promise<{
  caller: Caller;
  evaluation: CallerCertificationEvaluation;
}> {
  const [caller] = await db
    .select()
    .from(callersTable)
    .where(eq(callersTable.id, callerId));
  if (!caller) throw new Error(`Caller ${callerId} not found`);

  const calls = await db
    .select()
    .from(callsTable)
    .where(eq(callsTable.callerId, callerId));

  const evaluation = evaluateCallerCertification(calls);

  // Only transition between unqualified <-> eligible automatically; never auto-certify!
  if (
    caller.certificationStatus === "unqualified" &&
    evaluation.meetsAllAutomatedCriteria
  ) {
    const [updated] = await db
      .update(callersTable)
      .set({ certificationStatus: "eligible", updatedAt: new Date() })
      .where(eq(callersTable.id, callerId))
      .returning();
    return { caller: updated!, evaluation };
  }

  if (
    caller.certificationStatus === "eligible" &&
    !evaluation.meetsAllAutomatedCriteria
  ) {
    const [updated] = await db
      .update(callersTable)
      .set({ certificationStatus: "unqualified", updatedAt: new Date() })
      .where(eq(callersTable.id, callerId))
      .returning();
    return { caller: updated!, evaluation };
  }

  return { caller, evaluation };
}

export async function approveCallerCertification(
  callerId: number,
  actor: string,
  reason = "Passed automated certification gate and manual admin review",
): Promise<{ caller: Caller; evaluation: CallerCertificationEvaluation }> {
  const { caller, evaluation } = await syncCallerEligibility(callerId);

  if (!evaluation.meetsAllAutomatedCriteria) {
    throw new Error(
      `Caller @${caller.username} cannot be certified yet: ${evaluation.failureReasons.join("; ")}`,
    );
  }

  const previousStatus = caller.certificationStatus;
  const [updated] = await db
    .update(callersTable)
    .set({
      certificationStatus: "certified",
      certifiedAt: new Date(),
      certifiedBy: actor,
      certificationNotes: reason,
      updatedAt: new Date(),
    })
    .where(eq(callersTable.id, callerId))
    .returning();

  await db.insert(certificationAuditLogTable).values({
    callerId,
    previousStatus,
    newStatus: "certified",
    actor,
    reason,
    metricsSnapshot: evaluation as unknown as Record<string, unknown>,
  });

  return { caller: updated!, evaluation };
}

export async function revokeCallerCertification(
  callerId: number,
  actor: string,
  reason = "Certification revoked by administrator",
): Promise<{ caller: Caller; evaluation: CallerCertificationEvaluation }> {
  const { caller, evaluation } = await syncCallerEligibility(callerId);
  const previousStatus = caller.certificationStatus;

  const [updated] = await db
    .update(callersTable)
    .set({
      certificationStatus: "revoked",
      certificationNotes: reason,
      updatedAt: new Date(),
    })
    .where(eq(callersTable.id, callerId))
    .returning();

  await db.insert(certificationAuditLogTable).values({
    callerId,
    previousStatus,
    newStatus: "revoked",
    actor,
    reason,
    metricsSnapshot: evaluation as unknown as Record<string, unknown>,
  });

  return { caller: updated!, evaluation };
}

export async function getFullLeaderboard(options: {
  timeframe?: "7d" | "30d" | "all";
  sortBy?: "hitRate" | "aggregateReturn" | "avgAth" | "calls";
  certifiedOnly?: boolean;
} = {}): Promise<LeaderboardEntry[]> {
  const callers = await db
    .select()
    .from(callersTable)
    .orderBy(desc(callersTable.createdAt));
  const allCalls = await db
    .select()
    .from(callsTable)
    .orderBy(desc(callsTable.calledAt));

  const callsByCaller = new Map<number, Call[]>();
  for (const call of allCalls) {
    const arr = callsByCaller.get(call.callerId) ?? [];
    arr.push(call);
    callsByCaller.set(call.callerId, arr);
  }

  return buildLeaderboard(
    callers.map((caller) => ({
      caller,
      calls: callsByCaller.get(caller.id) ?? [],
    })),
    options,
  );
}
