/**
 * Automated caller reward payouts: database, RPC, and worker wiring
 * =================================================================
 * Connects the pure payout rules and engine to PostgreSQL and Solana RPC.
 * Disabled unless `REWARD_PAYOUTS_MODE` is set; see docs/AUTOMATED_PAYOUTS.md.
 * The signing key is read only from the environment and is never logged,
 * returned by an endpoint, or written to the database.
 */

import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callerRewardPayoutControlsTable,
  callerRewardPayoutsTable,
  callersTable,
  callsTable,
  treasuryPaymentNotificationsTable,
  type CallerRewardPayout,
} from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";
import {
  runPayoutCycle,
  type ChainClient,
  type PayoutCycleResult,
  type PayoutEvent,
  type PayoutRecord,
  type PayoutStore,
  type SignatureStatus,
} from "./rewardPayoutEngine";
import {
  computeRewardAccruals,
  initialRewardDisposition,
  lamportsToSol,
  readRewardPayoutConfig,
  type RewardHoldReason,
  type RewardPayoutConfig,
  type RewardPayoutStatus,
} from "./rewardPayoutPolicy";
import {
  decodeAddress,
  loadPayoutSigner,
  type PayoutSigner,
} from "./solanaTransfer";
import {
  getAllWalletPositions,
  getConfiguredTradingWallets,
  rpc,
} from "./tradingWalletWatcher";
import { TREASURY_WALLET_ADDRESS } from "./treasuryConstants";
import { getSolPriceUsd } from "./treasuryPaymentWatcher";

const POLL_INTERVAL_MS = 20_000;
/** Accrual recomputes positions from every recorded trade; do it at most once a minute. */
const ACCRUAL_INTERVAL_MS = 60_000;
const CONTROLS_ID = "default";
/**
 * Holds an admin may lift. Lifting one only re-queues the reward: the wallet,
 * rent, and hard-limit checks all run again at send time, so approving cannot
 * push through a transfer the engine would still refuse.
 */
const APPROVABLE_HOLDS: RewardHoldReason[] = [
  "caller_not_monetized",
  "below_minimum",
  "above_auto_limit",
  "manual_hold",
  "invalid_payout_wallet",
  "below_rent_minimum",
];

const payouts = callerRewardPayoutsTable;

function toRecord(row: CallerRewardPayout): PayoutRecord {
  return {
    id: row.id,
    callerId: row.callerId,
    guildId: row.guildId,
    amountLamports: row.amountLamports,
    status: row.status as RewardPayoutStatus,
    holdReason: row.holdReason,
    payoutWallet: row.payoutWallet,
    transactionSignature: row.transactionSignature,
    lastValidBlockHeight: row.lastValidBlockHeight,
    attempts: row.attempts,
    approvedByAdmin: row.decidedBy !== null,
  };
}

export async function resolveCallerPayoutWallet(
  callerId: number,
  guildId: string,
): Promise<string | null> {
  const [row] = await db
    .select({
      rootWallet: callersTable.payoutWallet,
      profileWallet: callerGroupProfilesTable.payoutWallet,
    })
    .from(callersTable)
    .leftJoin(
      callerGroupProfilesTable,
      and(
        eq(callerGroupProfilesTable.callerId, callersTable.id),
        eq(callerGroupProfilesTable.guildId, guildId),
      ),
    )
    .where(eq(callersTable.id, callerId))
    .limit(1);
  const wallet = (row?.profileWallet ?? row?.rootWallet)?.trim();
  return wallet ? wallet : null;
}

async function isCallerMonetized(
  callerId: number,
  guildId: string,
): Promise<boolean> {
  const [row] = await db
    .select({
      homeGuildId: callersTable.guildId,
      rootStatus: callersTable.certificationStatus,
      profileStatus: callerGroupProfilesTable.certificationStatus,
    })
    .from(callersTable)
    .leftJoin(
      callerGroupProfilesTable,
      and(
        eq(callerGroupProfilesTable.callerId, callersTable.id),
        eq(callerGroupProfilesTable.guildId, guildId),
      ),
    )
    .where(eq(callersTable.id, callerId))
    .limit(1);
  if (!row) return false;
  if (row.profileStatus !== null) return row.profileStatus === "certified";
  return row.homeGuildId === guildId && row.rootStatus === "certified";
}

export const dbPayoutStore: PayoutStore = {
  async isPaused() {
    const [controls] = await db
      .select({ paused: callerRewardPayoutControlsTable.paused })
      .from(callerRewardPayoutControlsTable)
      .where(eq(callerRewardPayoutControlsTable.id, CONTROLS_ID))
      .limit(1);
    return controls?.paused ?? false;
  },

  async listByStatus(status, limit) {
    const rows = await db
      .select()
      .from(payouts)
      .where(eq(payouts.status, status))
      .orderBy(asc(payouts.createdAt), asc(payouts.id))
      .limit(limit);
    return rows.map(toRecord);
  },

  async listHeldFor(reason, limit) {
    const rows = await db
      .select()
      .from(payouts)
      .where(and(eq(payouts.status, "held"), eq(payouts.holdReason, reason)))
      .orderBy(asc(payouts.createdAt), asc(payouts.id))
      .limit(limit);
    return rows.map(toRecord);
  },

  resolvePayoutWallet: resolveCallerPayoutWallet,

  async outflowLamportsSince(since) {
    const [row] = await db
      .select({
        total: sql<number>`coalesce(sum(${payouts.amountLamports}), 0)::double precision`,
      })
      .from(payouts)
      .where(
        and(
          inArray(payouts.status, ["sending", "confirmed"]),
          gte(payouts.sentAt, since),
        ),
      );
    return Number(row?.total ?? 0);
  },

  async findConfirmedSignatureBefore(before) {
    const [row] = await db
      .select({ signature: payouts.transactionSignature })
      .from(payouts)
      .where(and(eq(payouts.status, "confirmed"), lte(payouts.confirmedAt, before)))
      .orderBy(desc(payouts.confirmedAt))
      .limit(1);
    return row?.signature ?? null;
  },

  async claimForSending(id, input) {
    const claimed = await db
      .update(payouts)
      .set({
        status: "sending",
        holdReason: null,
        transactionSignature: input.signature,
        lastValidBlockHeight: input.lastValidBlockHeight,
        payoutWallet: input.payoutWallet,
        attempts: sql`${payouts.attempts} + 1`,
        lastError: null,
        sentAt: input.sentAt,
        updatedAt: input.sentAt,
      })
      .where(and(eq(payouts.id, id), eq(payouts.status, "pending")))
      .returning({ id: payouts.id });
    return claimed.length === 1;
  },

  async markConfirmed(id, confirmedAt) {
    await db
      .update(payouts)
      .set({
        status: "confirmed",
        confirmedAt,
        lastError: null,
        updatedAt: confirmedAt,
      })
      .where(and(eq(payouts.id, id), eq(payouts.status, "sending")));
  },

  async markFailed(id, error) {
    await db
      .update(payouts)
      .set({ status: "failed", lastError: error, updatedAt: new Date() })
      .where(and(eq(payouts.id, id), eq(payouts.status, "sending")));
  },

  async returnToPending(id, error) {
    await db
      .update(payouts)
      .set({ status: "pending", lastError: error, updatedAt: new Date() })
      .where(and(eq(payouts.id, id), eq(payouts.status, "sending")));
  },

  async hold(id, reason) {
    await db
      .update(payouts)
      .set({ status: "held", holdReason: reason, updatedAt: new Date() })
      .where(and(eq(payouts.id, id), eq(payouts.status, "pending")));
  },

  async release(id) {
    await db
      .update(payouts)
      .set({ status: "pending", holdReason: null, updatedAt: new Date() })
      .where(
        and(
          eq(payouts.id, id),
          eq(payouts.status, "held"),
          eq(payouts.holdReason, "no_payout_wallet"),
        ),
      );
  },
};

export const rpcChainClient: ChainClient = {
  async getBalance(address) {
    const result = await rpc<{ value: number }>("getBalance", [
      address,
      { commitment: "confirmed" },
    ]);
    if (!Number.isSafeInteger(result.value) || result.value < 0) {
      throw new Error("Solana RPC returned an invalid balance");
    }
    return result.value;
  },

  async getLatestBlockhash() {
    const result = await rpc<{
      value: { blockhash: string; lastValidBlockHeight: number };
    }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const { blockhash, lastValidBlockHeight } = result.value ?? {};
    if (
      typeof blockhash !== "string" ||
      !decodeAddress(blockhash) ||
      !Number.isSafeInteger(lastValidBlockHeight)
    ) {
      throw new Error("Solana RPC returned an invalid blockhash");
    }
    return { blockhash, lastValidBlockHeight };
  },

  async getFinalizedBlockHeight() {
    const height = await rpc<number>("getBlockHeight", [
      { commitment: "finalized" },
    ]);
    if (!Number.isSafeInteger(height) || height <= 0) {
      throw new Error("Solana RPC returned an invalid block height");
    }
    return height;
  },

  async getSignatureStatus(signature): Promise<SignatureStatus | null> {
    const result = await rpc<{
      value: Array<{ confirmationStatus?: string | null; err?: unknown } | null>;
    }>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
    const status = result.value?.[0];
    if (!status) return null;
    return {
      confirmationStatus: status.confirmationStatus ?? null,
      err: status.err ?? null,
    };
  },

  async sendTransaction(base64) {
    await rpc<string>("sendTransaction", [
      base64,
      { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 5 },
    ]);
  },
};

let cachedSigner: { secret: string; signer: PayoutSigner | null } | null = null;

/** The configured payout signer, or null when no usable key is present. */
export function getPayoutSigner(
  env: NodeJS.ProcessEnv = process.env,
): PayoutSigner | null {
  const secret = env["REWARD_PAYOUT_WALLET_SECRET_KEY"] ?? "";
  if (cachedSigner && cachedSigner.secret === secret) return cachedSigner.signer;
  let signer: PayoutSigner | null = null;
  if (secret.trim()) {
    try {
      signer = loadPayoutSigner(secret);
    } catch (error) {
      logger.error(
        { reason: error instanceof Error ? error.message : "unknown" },
        "Reward payout wallet key could not be loaded; payouts will not send",
      );
    }
  }
  cachedSigner = { secret, signer };
  return signer;
}

/**
 * Adds a ledger row for every newly closed, profitable, call-matched position.
 * Existing rows are never altered, so an accrued amount is final.
 */
export async function syncRewardAccruals(
  config: RewardPayoutConfig,
  now: Date,
): Promise<number> {
  const startAt = config.startAt;
  if (!startAt) return 0;
  const tradingWallets = new Set(getConfiguredTradingWallets());
  if (!tradingWallets.size) return 0;

  const positions = (await getAllWalletPositions()).filter(
    (position) =>
      tradingWallets.has(position.walletAddress) &&
      position.status === "closed" &&
      position.matchedCallId !== null &&
      position.closedAt !== null &&
      position.closedAt.getTime() >= startAt.getTime(),
  );
  if (!positions.length) return 0;

  const callIds = [...new Set(positions.map((position) => position.matchedCallId!))];
  const calls = await db
    .select({
      id: callsTable.id,
      callerId: callsTable.callerId,
      guildId: callsTable.guildId,
    })
    .from(callsTable)
    .where(inArray(callsTable.id, callIds));
  const accruals = computeRewardAccruals(
    positions,
    new Map(calls.map((call) => [call.id, call])),
    config,
    now,
  );
  if (!accruals.length) return 0;

  const existing = await db
    .select({ positionKey: payouts.positionKey })
    .from(payouts)
    .where(
      inArray(
        payouts.positionKey,
        accruals.map((accrual) => accrual.positionKey),
      ),
    );
  const known = new Set(existing.map((row) => row.positionKey));

  let created = 0;
  for (const accrual of accruals) {
    if (known.has(accrual.positionKey)) continue;
    const monetized = await isCallerMonetized(accrual.callerId, accrual.guildId);
    const disposition = initialRewardDisposition(
      accrual.amountLamports,
      monetized,
      config,
    );
    const inserted = await db
      .insert(payouts)
      .values({
        ...accrual,
        status: disposition.status,
        holdReason: disposition.status === "held" ? disposition.holdReason : null,
      })
      .onConflictDoNothing({ target: payouts.positionKey })
      .returning({ id: payouts.id });
    if (inserted.length) {
      created += 1;
      logger.info(
        {
          payoutId: inserted[0]!.id,
          callId: accrual.callId,
          amountSol: lamportsToSol(accrual.amountLamports),
          status: disposition.status,
          holdReason:
            disposition.status === "held" ? disposition.holdReason : undefined,
        },
        "Accrued caller reward",
      );
    }
  }
  return created;
}

/**
 * Hands each finalized reward to the existing earnings-card queue. When the
 * payout wallet is the treasury wallet the treasury watcher already queues the
 * card from the chain, so this only marks the reward as handled.
 *
 * The treasury watcher also follows REWARD_PAYOUT_WALLET_ADDRESS, so it can
 * queue the same transfer. Both inserts use the (signature, caller) unique
 * key, which keeps it to one card. This one names the caller the reward was
 * for, so it still works when a payout wallet is shared and the watcher
 * declines to guess.
 */
async function queueConfirmedNotifications(payerAddress: string | null): Promise<void> {
  const awaiting = await db
    .select()
    .from(payouts)
    .where(and(eq(payouts.status, "confirmed"), isNull(payouts.notificationQueuedAt)))
    .orderBy(asc(payouts.confirmedAt))
    .limit(25);
  if (!awaiting.length) return;

  let solPriceUsd: number | null = null;
  for (const row of awaiting) {
    if (payerAddress !== TREASURY_WALLET_ADDRESS) {
      if (!row.transactionSignature || !row.payoutWallet) continue;
      solPriceUsd ??= await getSolPriceUsd();
      const amountUsd = lamportsToSol(row.amountLamports) * solPriceUsd;
      if (!Number.isFinite(amountUsd) || amountUsd <= 0) continue;
      await db
        .insert(treasuryPaymentNotificationsTable)
        .values({
          transactionSignature: row.transactionSignature,
          callerId: row.callerId,
          guildId: row.guildId,
          payoutWallet: row.payoutWallet,
          amountUsd,
        })
        .onConflictDoNothing({
          target: [
            treasuryPaymentNotificationsTable.transactionSignature,
            treasuryPaymentNotificationsTable.callerId,
          ],
        });
    }
    await db
      .update(payouts)
      .set({ notificationQueuedAt: new Date() })
      .where(eq(payouts.id, row.id));
  }
}

function logPayoutEvent(event: PayoutEvent): void {
  switch (event.type) {
    case "sent":
      logger.info(
        {
          payoutId: event.id,
          signature: event.signature,
          amountSol: lamportsToSol(event.lamports),
        },
        "Caller reward transaction broadcast",
      );
      break;
    case "confirmed":
      logger.info(
        { payoutId: event.id, signature: event.signature },
        "Caller reward finalized",
      );
      break;
    case "failed":
      logger.error(
        { payoutId: event.id, reason: event.reason },
        "Caller reward needs review",
      );
      break;
    case "broadcast_error":
      logger.warn(
        { payoutId: event.id },
        "Caller reward broadcast was not acknowledged; it will be reconciled from the chain",
      );
      break;
    default:
      logger.info({ payoutId: event.id, event: event.type }, "Caller reward updated");
  }
}

export interface RewardPayoutCycleSummary {
  at: Date;
  accrued: number;
  result: PayoutCycleResult;
}

let polling = false;
let workerTimer: NodeJS.Timeout | null = null;
let lastCycle: RewardPayoutCycleSummary | null = null;
let lastDryRunFingerprint = "";
let lastAccrualAt = 0;

export function getLastRewardPayoutCycle(): RewardPayoutCycleSummary | null {
  return lastCycle;
}

export function resetRewardPayoutWorkerForTests(): void {
  lastCycle = null;
  lastDryRunFingerprint = "";
  lastAccrualAt = 0;
  cachedSigner = null;
}

export async function pollRewardPayoutsOnce(): Promise<RewardPayoutCycleSummary | null> {
  if (polling) return null;
  polling = true;
  try {
    const config = readRewardPayoutConfig();
    const now = new Date();
    let accrued = 0;
    if (
      config.mode !== "off" &&
      !config.problems.length &&
      now.getTime() - lastAccrualAt >= ACCRUAL_INTERVAL_MS
    ) {
      accrued = await syncRewardAccruals(config, now);
      lastAccrualAt = now.getTime();
    }
    const signer = config.mode === "live" ? getPayoutSigner() : null;
    const result = await runPayoutCycle({
      config,
      store: dbPayoutStore,
      chain: rpcChainClient,
      signer,
      now: () => new Date(),
      onEvent: logPayoutEvent,
    });
    await queueConfirmedNotifications(signer?.address ?? config.expectedPayerAddress);

    if (config.mode === "dry_run") {
      const fingerprint = result.dryRun.map((entry) => entry.id).join(",");
      if (fingerprint && fingerprint !== lastDryRunFingerprint) {
        logger.info(
          {
            count: result.dryRun.length,
            totalSol: lamportsToSol(
              result.dryRun.reduce((sum, entry) => sum + entry.lamports, 0),
            ),
            payoutIds: result.dryRun.map((entry) => entry.id),
          },
          "Dry run: caller rewards that would be sent in live mode",
        );
      }
      lastDryRunFingerprint = fingerprint;
    }

    lastCycle = { at: now, accrued, result };
    recordOperationSignal("rewardPayouts", true);
    return lastCycle;
  } catch (error) {
    recordOperationSignal("rewardPayouts", false, "Reward payout worker failed.");
    throw error;
  } finally {
    polling = false;
  }
}

/**
 * While off, the only job is to follow transfers that were already broadcast
 * before the switch. Once none remain nothing can create more, so the worker
 * stops instead of polling the database forever.
 */
async function settleInFlightWhileOff(): Promise<void> {
  try {
    const cycle = await pollRewardPayoutsOnce();
    if (cycle && cycle.result.inFlight > 0) {
      const timer = setTimeout(() => void settleInFlightWhileOff(), POLL_INTERVAL_MS);
      timer.unref?.();
    }
  } catch (error) {
    // Most likely the reward tables have not been pushed yet. That is fine
    // while the feature is off; say so once rather than every poll.
    logger.warn(
      { err: error },
      "Automated caller rewards are off and their ledger could not be read; skipping",
    );
  }
}

export function startRewardPayoutWorker(): void {
  if (workerTimer) return;
  const config = readRewardPayoutConfig();
  if (config.mode === "off") {
    logger.info(
      { problems: config.problems },
      "Automated caller rewards are off; only already-broadcast transfers are followed",
    );
    void settleInFlightWhileOff();
    return;
  }
  logger.info(
    { mode: config.mode, problems: config.problems },
    "Starting automated caller reward worker",
  );
  const tick = () => {
    void pollRewardPayoutsOnce().catch((error) => {
      logger.error({ err: error }, "Reward payout worker failed");
    });
  };
  tick();
  workerTimer = setInterval(tick, POLL_INTERVAL_MS);
  workerTimer.unref?.();
}

// ---------------------------------------------------------------------------
// Admin operations
// ---------------------------------------------------------------------------

export async function setRewardPayoutsPaused(
  paused: boolean,
  actor: string,
): Promise<void> {
  const now = new Date();
  await db
    .insert(callerRewardPayoutControlsTable)
    .values({ id: CONTROLS_ID, paused, updatedBy: actor, updatedAt: now })
    .onConflictDoUpdate({
      target: callerRewardPayoutControlsTable.id,
      set: { paused, updatedBy: actor, updatedAt: now },
    });
  logger.warn({ paused, actor }, "Automated caller rewards pause switch changed");
}

export async function getRewardPayoutControls(): Promise<{
  paused: boolean;
  updatedBy: string | null;
  updatedAt: Date | null;
}> {
  const [controls] = await db
    .select()
    .from(callerRewardPayoutControlsTable)
    .where(eq(callerRewardPayoutControlsTable.id, CONTROLS_ID))
    .limit(1);
  return {
    paused: controls?.paused ?? false,
    updatedBy: controls?.updatedBy ?? null,
    updatedAt: controls?.updatedAt ?? null,
  };
}

export async function listRewardPayouts(options: {
  status?: RewardPayoutStatus;
  limit: number;
}) {
  return db
    .select({
      payout: payouts,
      callerUsername: callersTable.username,
      callerDisplayName: callersTable.displayName,
      callSymbol: callsTable.symbol,
    })
    .from(payouts)
    .innerJoin(callersTable, eq(payouts.callerId, callersTable.id))
    .innerJoin(callsTable, eq(payouts.callId, callsTable.id))
    .where(options.status ? eq(payouts.status, options.status) : undefined)
    .orderBy(desc(payouts.createdAt), desc(payouts.id))
    .limit(options.limit);
}

export async function getRewardPayoutTotals(): Promise<
  Array<{ status: string; count: number; lamports: number }>
> {
  const rows = await db
    .select({
      status: payouts.status,
      count: sql<number>`count(*)::int`,
      lamports: sql<number>`coalesce(sum(${payouts.amountLamports}), 0)::double precision`,
    })
    .from(payouts)
    .groupBy(payouts.status);
  return rows.map((row) => ({
    status: row.status,
    count: row.count,
    lamports: Number(row.lamports),
  }));
}

export async function getRewardPayout(id: number): Promise<CallerRewardPayout | null> {
  const [row] = await db.select().from(payouts).where(eq(payouts.id, id)).limit(1);
  return row ?? null;
}

/** held -> pending. Only for holds a person is allowed to lift. */
export async function approveRewardPayout(id: number, actor: string): Promise<boolean> {
  const now = new Date();
  const updated = await db
    .update(payouts)
    .set({ status: "pending", holdReason: null, decidedBy: actor, updatedAt: now })
    .where(
      and(
        eq(payouts.id, id),
        eq(payouts.status, "held"),
        inArray(payouts.holdReason, APPROVABLE_HOLDS),
      ),
    )
    .returning({ id: payouts.id });
  return updated.length === 1;
}

/** pending -> held, so a queued reward is not sent until approved again. */
export async function holdRewardPayout(id: number, actor: string): Promise<boolean> {
  const updated = await db
    .update(payouts)
    .set({
      status: "held",
      holdReason: "manual_hold",
      decidedBy: actor,
      updatedAt: new Date(),
    })
    .where(and(eq(payouts.id, id), eq(payouts.status, "pending")))
    .returning({ id: payouts.id });
  return updated.length === 1;
}

/** Permanently drops a reward that has not been broadcast. */
export async function cancelRewardPayout(id: number, actor: string): Promise<boolean> {
  const updated = await db
    .update(payouts)
    .set({ status: "cancelled", decidedBy: actor, updatedAt: new Date() })
    .where(
      and(eq(payouts.id, id), inArray(payouts.status, ["pending", "held", "failed"])),
    )
    .returning({ id: payouts.id });
  return updated.length === 1;
}

export type RetryOutcome =
  | "requeued"
  | "confirmed_on_chain"
  | "still_in_flight"
  | "needs_confirmation"
  | "not_failed";

/**
 * Re-queues a failed reward, but only after asking the chain about its last
 * signature. If that transfer actually landed the reward is marked paid
 * instead, and if the chain has no record the admin must state that they
 * checked before it is queued again.
 */
export async function retryRewardPayout(
  id: number,
  actor: string,
  confirmedNotOnChain: boolean,
  chain: ChainClient = rpcChainClient,
): Promise<RetryOutcome> {
  const row = await getRewardPayout(id);
  if (!row || row.status !== "failed") return "not_failed";

  if (row.transactionSignature) {
    const status = await chain.getSignatureStatus(row.transactionSignature);
    if (status) {
      if (status.confirmationStatus !== "finalized") return "still_in_flight";
      if (!status.err) {
        const now = new Date();
        await db
          .update(payouts)
          .set({
            status: "confirmed",
            confirmedAt: now,
            lastError: null,
            decidedBy: actor,
            updatedAt: now,
          })
          .where(and(eq(payouts.id, id), eq(payouts.status, "failed")));
        return "confirmed_on_chain";
      }
      // Finalized with an error: the transfer provably did not happen.
    } else if (!confirmedNotOnChain) {
      return "needs_confirmation";
    }
  }

  const updated = await db
    .update(payouts)
    .set({
      status: "pending",
      holdReason: null,
      attempts: 0,
      decidedBy: actor,
      updatedAt: new Date(),
    })
    .where(and(eq(payouts.id, id), eq(payouts.status, "failed")))
    .returning({ id: payouts.id });
  return updated.length === 1 ? "requeued" : "not_failed";
}
