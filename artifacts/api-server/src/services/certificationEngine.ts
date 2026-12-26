import { invalidEntry } from "./entryReview";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callersTable,
  callsTable,
  certificationAuditLogTable,
  type Call,
} from "@workspace/db/schema";
import { and, desc, eq, inArray, ne, sql, getTableColumns } from "drizzle-orm";
import {
  getGroupCallerByProfileId,
  getOrCreateCallerGroupProfile,
  type GroupCaller,
} from "./callerGroupService";

export const CERTIFICATION_RULES = {
  MIN_QUALIFYING_CALLS: 10,
  MIN_HIT_RATE_PCT: 60,
  MIN_NET_POSITIVE_MULTIPLIER: 1.5,
} as const;

export function canApproveCertificationException(status: string): boolean {
  return ["unqualified", "eligible", "revoked"].includes(status);
}

export const CALL_WINDOW_MS = 24 * 60 * 60 * 1000;

// Use the existing unique (call_id, horizon) index. Old, unpriced poll
// attempts must not turn a gap in coverage into a losing call.
export const scoredCallFields = {
  ...getTableColumns(callsTable),
  invalidEntry: invalidEntry.as("invalid_entry"),
  hasPricedCheckpoint: sql<boolean>`exists (
    select 1 from call_outcome_snapshots s
    where s.call_id = "calls"."id" and s.mint = "calls"."mint"
      and s.price_usd > 0 and s.liquidity_usd > 0 and s.return_multiple is not null
      and s.captured_at >= s.target_at and s.pair_dead = false
      and s.captured_at > "calls"."called_at"
      and s.captured_at <= "calls"."called_at" + interval '24 hours'
  )`.as("has_priced_checkpoint"),
};

export interface CallMetricInput {
  invalidEntry?: boolean;
  entryPriceUsd?: number;
  calledAt?: Date;
  hasPricedCheckpoint?: boolean;
  id?: number;
  netReturnPct: number;
  currentMultiplier: number;
  athMultiplier: number;
  entryMarketCapUsd?: number | null;
  athMarketCapUsd?: number | null;
}

type CallPeakInput = Pick<
  CallMetricInput,
  "athMultiplier" | "entryMarketCapUsd" | "athMarketCapUsd"
>;

/** Peak multiple since the call: market-cap based when both caps are known. */
export function callPeakMultiplier(call: CallPeakInput): number {
  const entryMarketCapUsd = call.entryMarketCapUsd;
  const athMarketCapUsd = call.athMarketCapUsd;
  return typeof entryMarketCapUsd === "number" &&
    Number.isFinite(entryMarketCapUsd) &&
    entryMarketCapUsd > 0 &&
    typeof athMarketCapUsd === "number" &&
    Number.isFinite(athMarketCapUsd)
    ? athMarketCapUsd / entryMarketCapUsd
    : call.athMultiplier;
}

export function isNetPositiveCall(call: CallPeakInput): boolean {
  const peakMultiplier = callPeakMultiplier(call);

  return (
    Number.isFinite(peakMultiplier) &&
    peakMultiplier >= CERTIFICATION_RULES.MIN_NET_POSITIVE_MULTIPLIER
  );
}

export function isUnverifiedCall(call: CallMetricInput, nowMs: number, windowMs = CALL_WINDOW_MS) {
  if (call.invalidEntry) return true;
  if (call.entryPriceUsd !== undefined &&
      (!Number.isFinite(call.entryPriceUsd) || call.entryPriceUsd <= 0)) return true;
  return call.hasPricedCheckpoint === false && call.calledAt !== undefined &&
    nowMs - call.calledAt.getTime() >= windowMs && !isNetPositiveCall(call);
}

export interface CallerCertificationEvaluation {
  unverifiedCallsCount?: number;
  totalCallsCount: number;
  positiveCallsCount: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  meetsCallCount: boolean;
  meetsHitRate: boolean;
  meetsAllAutomatedCriteria: boolean;
  failureReasons: string[];
}

export function evaluateCallerCertification(
  history: CallMetricInput[],
  nowMs = Date.now(),
): CallerCertificationEvaluation {
  const calls = history.filter(call => !isUnverifiedCall(call, nowMs));
  const totalCallsCount = calls.length;
  const positiveCallsCount = calls.filter(isNetPositiveCall).length;

  const hitRatePct =
    totalCallsCount > 0
      ? Number(((positiveCallsCount / totalCallsCount) * 100).toFixed(2))
      : 0;

  const aggregateReturnPct = Number(
    calls.reduce((acc, c) => acc + c.netReturnPct, 0).toFixed(2),
  );

  const avgReturnPct =
    totalCallsCount > 0
      ? Number((aggregateReturnPct / totalCallsCount).toFixed(2))
      : 0;

  const avgMultiplier =
    totalCallsCount > 0
      ? Number(
          (
            calls.reduce((acc, c) => acc + c.currentMultiplier, 0) /
            totalCallsCount
          ).toFixed(2),
        )
      : 0;

  const avgAthMultiplier =
    totalCallsCount > 0
      ? Number(
          (
            calls.reduce((acc, c) => acc + c.athMultiplier, 0) /
            totalCallsCount
          ).toFixed(2),
        )
      : 0;

  const bestAthMultiplier =
    totalCallsCount > 0
      ? Number(Math.max(...calls.map((c) => c.athMultiplier)).toFixed(2))
      : 0;

  const meetsCallCount =
    totalCallsCount >= CERTIFICATION_RULES.MIN_QUALIFYING_CALLS;
  const meetsHitRate = hitRatePct >= CERTIFICATION_RULES.MIN_HIT_RATE_PCT;

  const failureReasons: string[] = [];
  if (!meetsCallCount) {
    failureReasons.push(
      `Needs at least ${CERTIFICATION_RULES.MIN_QUALIFYING_CALLS} total calls (has ${totalCallsCount})`,
    );
  }
  if (!meetsHitRate) {
    failureReasons.push(
      `Needs >=${CERTIFICATION_RULES.MIN_HIT_RATE_PCT}% net-positive hit rate; each call must reach >=${CERTIFICATION_RULES.MIN_NET_POSITIVE_MULTIPLIER}x market-cap peak (has ${hitRatePct}%)`,
    );
  }

  return {
    unverifiedCallsCount: history.length - totalCallsCount,
    totalCallsCount,
    positiveCallsCount,
    hitRatePct,
    aggregateReturnPct,
    avgReturnPct,
    avgMultiplier,
    avgAthMultiplier,
    bestAthMultiplier,
    meetsCallCount,
    meetsHitRate,
    meetsAllAutomatedCriteria: meetsCallCount && meetsHitRate,
    failureReasons,
  };
}

export interface LeaderboardEntry {
  rank: number;
  caller: GroupCaller;
  totalCalls: number;
  allTimeCalls: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  certification: CallerCertificationEvaluation;
}

export function buildLeaderboard(
  callersWithCalls: Array<{ caller: GroupCaller; calls: Call[] }>,
  options: {
    timeframe?: "7d" | "30d" | "all";
    sortBy?: "hitRate" | "aggregateReturn" | "avgAth" | "calls";
    certifiedOnly?: boolean;
    now?: Date;
  } = {},
): LeaderboardEntry[] {
  const now = options.now ?? new Date();
  const timeframe = options.timeframe ?? "all";
  const sortBy = options.sortBy ?? "hitRate";

  const cutoffMs =
    timeframe === "7d"
      ? now.getTime() - 7 * 24 * 60 * 60 * 1000
      : timeframe === "30d"
        ? now.getTime() - 30 * 24 * 60 * 60 * 1000
        : 0;

  const positiveCallsByCaller = new Map<number, number>();
  const entries: LeaderboardEntry[] = callersWithCalls
    .filter(
      ({ caller }) =>
        !options.certifiedOnly || caller.certificationStatus === "certified",
    )
    .map(({ caller, calls }) => {
      const certification = evaluateCallerCertification(calls, now.getTime());
      const scopedCalls = calls.filter((c) =>
        c.calledAt.getTime() >= cutoffMs && !isUnverifiedCall(c, now.getTime()));

      const totalCalls = scopedCalls.length;
      const positive = scopedCalls.filter(isNetPositiveCall).length;
      positiveCallsByCaller.set(caller.id, positive);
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
        allTimeCalls: certification.totalCallsCount,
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
    const hitRateOrder =
      (positiveCallsByCaller.get(b.caller.id) ?? 0) * a.totalCalls -
      (positiveCallsByCaller.get(a.caller.id) ?? 0) * b.totalCalls;
    return (
      hitRateOrder ||
      b.totalCalls - a.totalCalls ||
      b.aggregateReturnPct - a.aggregateReturnPct
    );
  });

  return entries.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}

export async function syncCallerEligibility(
  groupProfileId: number,
  options: { autoCertify?: boolean } = {},
): Promise<{
  caller: GroupCaller;
  evaluation: CallerCertificationEvaluation;
  autoCertified: boolean;
}> {
  const autoCertify = options.autoCertify !== false;
  const caller = await getGroupCallerByProfileId(groupProfileId);
  if (!caller) throw new Error(`Caller group profile ${groupProfileId} not found`);

  const calls = await db
    .select(scoredCallFields)
    .from(callsTable)
    .where(
      and(
        eq(callsTable.callerId, caller.callerId),
        eq(callsTable.guildId, caller.guildId),
      ),
    );

  const evaluation = evaluateCallerCertification(calls);

  // Never auto-certify revoked callers — only admin approve/exception may revive them.
  if (
    autoCertify &&
    (caller.certificationStatus === "unqualified" ||
      caller.certificationStatus === "eligible") &&
    evaluation.meetsAllAutomatedCriteria
  ) {
    const previousStatus = caller.certificationStatus;
    const certifiedAt = new Date();
    const reason =
      "Automatically certified after clearing the 10-call / 60% / 1.5x gate";
    const [updated] = await db
      .update(callerGroupProfilesTable)
      .set({
        certificationStatus: "certified",
        certifiedAt,
        certifiedBy: "system:auto-certify",
        certificationNotes: reason,
        updatedAt: certifiedAt,
      })
      .where(
        and(
          eq(callerGroupProfilesTable.id, groupProfileId),
          eq(
            callerGroupProfilesTable.certificationStatus,
            previousStatus,
          ),
        ),
      )
      .returning();

    if (!updated) {
      const current = await getGroupCallerByProfileId(groupProfileId);
      if (current?.certificationStatus === "certified") {
        return { caller: current, evaluation, autoCertified: false };
      }
      throw new Error("Caller certification changed before auto-certify completed.");
    }

    await db.insert(certificationAuditLogTable).values({
      callerId: caller.callerId,
      guildId: caller.guildId,
      previousStatus,
      newStatus: "certified",
      actor: "system:auto-certify",
      reason,
      metricsSnapshot: evaluation as unknown as Record<string, unknown>,
    });

    const certifiedCaller = (await getGroupCallerByProfileId(groupProfileId))!;
    // Same delivery path as manual certify in routes/scanner.ts.
    // Dynamic import avoids a static cycle with discordBot/telegramBot.
    const { notifyCallerMonetized } = await import(
      "./certificationNotifications"
    );
    await notifyCallerMonetized(certifiedCaller, {
      evaluation,
      trigger: "auto_certify",
    });

    return { caller: certifiedCaller, evaluation, autoCertified: true };
  }

  if (
    !autoCertify &&
    caller.certificationStatus === "unqualified" &&
    evaluation.meetsAllAutomatedCriteria
  ) {
    await db
      .update(callerGroupProfilesTable)
      .set({ certificationStatus: "eligible", updatedAt: new Date() })
      .where(eq(callerGroupProfilesTable.id, groupProfileId));
    return {
      caller: (await getGroupCallerByProfileId(groupProfileId))!,
      evaluation,
      autoCertified: false,
    };
  }

  if (
    caller.certificationStatus === "eligible" &&
    !evaluation.meetsAllAutomatedCriteria
  ) {
    await db
      .update(callerGroupProfilesTable)
      .set({ certificationStatus: "unqualified", updatedAt: new Date() })
      .where(eq(callerGroupProfilesTable.id, groupProfileId));
    return {
      caller: (await getGroupCallerByProfileId(groupProfileId))!,
      evaluation,
      autoCertified: false,
    };
  }

  return { caller, evaluation, autoCertified: false };
}

export async function approveCallerCertification(
  groupProfileId: number,
  actor: string,
  reason = "Passed automated certification gate and manual admin review",
): Promise<{
  caller: GroupCaller;
  evaluation: CallerCertificationEvaluation;
  changed: boolean;
}> {
  // Keep admin attribution: sync metrics/eligibility without system auto-certify.
  const { caller, evaluation } = await syncCallerEligibility(groupProfileId, {
    autoCertify: false,
  });

  if (caller.certificationStatus === "certified") {
    return { caller, evaluation, changed: false };
  }

  if (!evaluation.meetsAllAutomatedCriteria) {
    throw new Error(
      `Caller @${caller.username} cannot be certified yet: ${evaluation.failureReasons.join("; ")}`,
    );
  }

  const previousStatus = caller.certificationStatus;
  const [updated] = await db
    .update(callerGroupProfilesTable)
    .set({
      certificationStatus: "certified",
      certifiedAt: new Date(),
      certifiedBy: actor,
      certificationNotes: reason,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(callerGroupProfilesTable.id, groupProfileId),
        ne(callerGroupProfilesTable.certificationStatus, "certified"),
      ),
    )
    .returning();

  if (!updated) {
    const current = await getGroupCallerByProfileId(groupProfileId);
    if (current?.certificationStatus === "certified") {
      return { caller: current, evaluation, changed: false };
    }
    throw new Error("Caller certification changed before approval completed.");
  }

  await db.insert(certificationAuditLogTable).values({
    callerId: caller.callerId,
    guildId: caller.guildId,
    previousStatus,
    newStatus: "certified",
    actor,
    reason,
    metricsSnapshot: evaluation as unknown as Record<string, unknown>,
  });

  return {
    caller: (await getGroupCallerByProfileId(groupProfileId))!,
    evaluation,
    changed: true,
  };
}

export async function approveOneTimeCertificationException(
  groupProfileId: number,
  actor: string,
  auditReason?: string,
): Promise<{
  caller: GroupCaller;
  evaluation: CallerCertificationEvaluation;
  changed: boolean;
}> {
  const caller = await getGroupCallerByProfileId(groupProfileId);
  if (!caller) {
    throw new Error("Caller profile not found.");
  }
  if (!canApproveCertificationException(caller.certificationStatus)) {
    throw new Error("This caller is already monetized or cannot receive an exception.");
  }

  const calls = await db
    .select(scoredCallFields)
    .from(callsTable)
    .where(
      and(
        eq(callsTable.callerId, caller.callerId),
        eq(callsTable.guildId, caller.guildId),
      ),
    );
  const evaluation = evaluateCallerCertification(calls);
  const approvedAt = new Date();
  const reason = auditReason?.trim() || "One-time monetization exception approved by an admin";

  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(callerGroupProfilesTable)
      .set({
        certificationStatus: "certified",
        certifiedAt: approvedAt,
        certifiedBy: actor,
        certificationNotes: reason,
        updatedAt: approvedAt,
      })
      .where(
        and(
          eq(callerGroupProfilesTable.id, groupProfileId),
          eq(callerGroupProfilesTable.certificationStatus, caller.certificationStatus),
        ),
      )
      .returning();

    if (!updated) {
      throw new Error("This one-time exception is no longer available.");
    }

    await tx.insert(certificationAuditLogTable).values({
      callerId: caller.callerId,
      guildId: caller.guildId,
      previousStatus: caller.certificationStatus,
      newStatus: "certified",
      actor,
      reason,
      metricsSnapshot: {
        ...evaluation,
        exception: "one_time_admin_approval",
      },
    });
  });

  const updatedCaller = await getGroupCallerByProfileId(groupProfileId);
  if (!updatedCaller) {
    throw new Error("Caller profile disappeared after certification.");
  }

  return { caller: updatedCaller, evaluation, changed: true };
}

export async function revokeCallerCertification(
  groupProfileId: number,
  actor: string,
  reason = "Certification revoked by administrator",
): Promise<{ caller: GroupCaller; evaluation: CallerCertificationEvaluation }> {
  // Do not auto-certify right before an admin revoke.
  const { caller, evaluation } = await syncCallerEligibility(groupProfileId, {
    autoCertify: false,
  });
  const previousStatus = caller.certificationStatus;

  await db
    .update(callerGroupProfilesTable)
    .set({
      certificationStatus: "revoked",
      certificationNotes: reason,
      updatedAt: new Date(),
    })
    .where(eq(callerGroupProfilesTable.id, groupProfileId));

  await db.insert(certificationAuditLogTable).values({
    callerId: caller.callerId,
    guildId: caller.guildId,
    previousStatus,
    newStatus: "revoked",
    actor,
    reason,
    metricsSnapshot: evaluation as unknown as Record<string, unknown>,
  });

  return {
    caller: (await getGroupCallerByProfileId(groupProfileId))!,
    evaluation,
  };
}

export async function getFullLeaderboard(options: {
  timeframe?: "7d" | "30d" | "all";
  sortBy?: "hitRate" | "aggregateReturn" | "avgAth" | "calls";
  certifiedOnly?: boolean;
  guildId?: string;
} = {}): Promise<LeaderboardEntry[]> {
  const [allCalls, existingProfiles] = await Promise.all([
    db
      .select(scoredCallFields)
      .from(callsTable)
      .where(options.guildId ? eq(callsTable.guildId, options.guildId) : undefined)
      .orderBy(desc(callsTable.calledAt)),
    db
      .select()
      .from(callerGroupProfilesTable)
      .where(
        options.guildId
          ? eq(callerGroupProfilesTable.guildId, options.guildId)
          : undefined,
      ),
  ]);
  const groupKeys = new Set<string>();
  for (const call of allCalls) {
    groupKeys.add(`${call.guildId}\u0000${call.callerId}`);
  }
  for (const profile of existingProfiles) {
    groupKeys.add(`${profile.guildId}\u0000${profile.callerId}`);
  }
  const groupPairs = Array.from(groupKeys, (key) => {
    const [guildId, callerId] = key.split("\u0000");
    return { guildId: guildId!, callerId: Number(callerId) };
  });
  const callerIds = [...new Set(groupPairs.map((pair) => pair.callerId))];
  const identities = callerIds.length
    ? await db
        .select()
        .from(callersTable)
        .where(inArray(callersTable.id, callerIds))
    : [];
  const identityById = new Map(identities.map((caller) => [caller.id, caller]));
  const callsByGroupCaller = new Map<string, Call[]>();
  for (const call of allCalls) {
    const key = `${call.guildId}\u0000${call.callerId}`;
    const arr = callsByGroupCaller.get(key) ?? [];
    arr.push(call);
    callsByGroupCaller.set(key, arr);
  }

  const currentCallers = await Promise.all(
    groupPairs.map(async ({ callerId, guildId }) => {
      const identity = identityById.get(callerId);
      if (!identity) return null;
      const caller = await getOrCreateCallerGroupProfile(identity, guildId);
      const key = `${guildId}\u0000${callerId}`;
      const calls = callsByGroupCaller.get(key) ?? [];
      if (
        caller.certificationStatus !== "unqualified" &&
        caller.certificationStatus !== "eligible"
      ) {
        return { caller, calls };
      }

      const evaluation = evaluateCallerCertification(calls);
      const nextStatus = evaluation.meetsAllAutomatedCriteria
        ? "eligible"
        : "unqualified";
      if (nextStatus === caller.certificationStatus) return { caller, calls };

      await db
        .update(callerGroupProfilesTable)
        .set({ certificationStatus: nextStatus, updatedAt: new Date() })
        .where(eq(callerGroupProfilesTable.id, caller.id));
      return { caller: { ...caller, certificationStatus: nextStatus }, calls };
    }),
  );

  return buildLeaderboard(
    currentCallers.filter(
      (entry): entry is { caller: GroupCaller; calls: Call[] } =>
        entry !== null,
    ),
    options,
  );
}
