/**
 * Caller reward payout engine
 * ===========================
 * The state machine that moves an accrued reward to a finalized on-chain
 * transfer. Storage, the chain, and the signer are injected, so the whole
 * machine is exercised in tests without a database, a network, or a key.
 *
 * Safety properties this file is responsible for:
 *  - A reward is broadcast only after its signature is durably recorded.
 *  - A reward returns to the send queue only when the chain proves the earlier
 *    transaction can never land; when that proof is unavailable it stops and
 *    waits for a person.
 *  - Every send is checked against the per-reward, daily, and balance limits
 *    at the moment of sending, not only when the reward was accrued.
 */

import type {
  RewardHoldReason,
  RewardPayoutConfig,
  RewardPayoutStatus,
} from "./rewardPayoutPolicy";
import {
  buildTransferTransaction,
  decodeAddress,
  decodeTransferTransaction,
  RENT_EXEMPT_MINIMUM_LAMPORTS,
  TRANSFER_FEE_LAMPORTS,
  type PayoutSigner,
} from "./solanaTransfer";

/** Blocks past a transaction's last valid height before it is treated as expired. */
export const EXPIRY_MARGIN_BLOCKS = 150;
export const MAX_SEND_ATTEMPTS = 5;
export const MAX_SENDS_PER_CYCLE = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A confirmed payout must be at least this old to prove the RPC serves history. */
const HISTORY_PROBE_MIN_AGE_MS = 10 * 60 * 1000;

export interface PayoutRecord {
  id: number;
  callerId: number;
  guildId: string;
  amountLamports: number;
  status: RewardPayoutStatus;
  holdReason: string | null;
  payoutWallet: string | null;
  transactionSignature: string | null;
  lastValidBlockHeight: number | null;
  attempts: number;
  /** True once an admin has explicitly approved this reward. */
  approvedByAdmin: boolean;
}

export interface PayoutStore {
  isPaused(): Promise<boolean>;
  listByStatus(status: RewardPayoutStatus, limit: number): Promise<PayoutRecord[]>;
  listHeldFor(reason: RewardHoldReason, limit: number): Promise<PayoutRecord[]>;
  /** The caller's current payout wallet for this group, or null. */
  resolvePayoutWallet(callerId: number, guildId: string): Promise<string | null>;
  /** Lamports sent or in flight since the given instant. */
  outflowLamportsSince(since: Date): Promise<number>;
  /** A signature this ledger saw finalized before `before`, or null. */
  findConfirmedSignatureBefore(before: Date): Promise<string | null>;
  /**
   * Atomically moves pending -> sending and records the signature. Returns
   * false when the row was no longer pending, in which case nothing is sent.
   */
  claimForSending(
    id: number,
    input: {
      signature: string;
      lastValidBlockHeight: number;
      payoutWallet: string;
      sentAt: Date;
    },
  ): Promise<boolean>;
  markConfirmed(id: number, confirmedAt: Date): Promise<void>;
  markFailed(id: number, error: string): Promise<void>;
  /** sending -> pending after the chain proved the transaction expired. */
  returnToPending(id: number, error: string): Promise<void>;
  /** pending -> held. */
  hold(id: number, reason: RewardHoldReason): Promise<void>;
  /** held -> pending for holds that clear on their own. */
  release(id: number): Promise<void>;
}

export interface SignatureStatus {
  confirmationStatus: string | null;
  err: unknown;
}

export interface ChainClient {
  getBalance(address: string): Promise<number>;
  getLatestBlockhash(): Promise<{
    blockhash: string;
    lastValidBlockHeight: number;
  }>;
  getFinalizedBlockHeight(): Promise<number>;
  /** Must search transaction history, not only the recent status cache. */
  getSignatureStatus(signature: string): Promise<SignatureStatus | null>;
  sendTransaction(base64: string): Promise<void>;
}

export interface PayoutCycleDeps {
  config: RewardPayoutConfig;
  store: PayoutStore;
  chain: ChainClient;
  /** Null when no usable key is configured. */
  signer: PayoutSigner | null;
  now: () => Date;
  onEvent?: (event: PayoutEvent) => void;
}

export type PayoutEvent =
  | { type: "confirmed"; id: number; signature: string }
  | { type: "failed"; id: number; reason: string }
  | { type: "expired"; id: number }
  | { type: "sent"; id: number; signature: string; lamports: number }
  | { type: "broadcast_error"; id: number }
  | { type: "held"; id: number; reason: RewardHoldReason }
  | { type: "released"; id: number };

export type SendBlocker =
  | "mode_not_live"
  | "config_invalid"
  | "paused"
  | "signer_unavailable"
  | "signer_mismatch"
  | "daily_cap"
  | "insufficient_balance";

export interface PayoutCycleResult {
  confirmed: number;
  failed: number;
  expired: number;
  inFlight: number;
  released: number;
  held: number;
  sent: number;
  sentLamports: number;
  /** Why pending rewards were not sent this cycle, if they were not. */
  blocker: SendBlocker | null;
  /** Rewards that would have been sent in dry-run mode. */
  dryRun: Array<{ id: number; lamports: number; payoutWallet: string }>;
}

function emptyResult(): PayoutCycleResult {
  return {
    confirmed: 0,
    failed: 0,
    expired: 0,
    inFlight: 0,
    released: 0,
    held: 0,
    sent: 0,
    sentLamports: 0,
    blocker: null,
    dryRun: [],
  };
}

/**
 * Settles every in-flight reward against the chain. Runs in every mode so a
 * transaction that was already broadcast is always followed to its end.
 */
async function reconcileSending(
  deps: PayoutCycleDeps,
  result: PayoutCycleResult,
): Promise<void> {
  const sending = await deps.store.listByStatus("sending", 100);
  if (!sending.length) return;

  // Read the height first: a transaction found afterwards is settled, and one
  // not found afterwards was provably absent at a later point than the height.
  const finalizedHeight = await deps.chain.getFinalizedBlockHeight();
  let historyVerified: boolean | null = null;

  for (const row of sending) {
    if (!row.transactionSignature || row.lastValidBlockHeight === null) {
      await deps.store.markFailed(
        row.id,
        "Send record is incomplete. Check the payout wallet history before retrying.",
      );
      result.failed += 1;
      deps.onEvent?.({ type: "failed", id: row.id, reason: "incomplete_record" });
      continue;
    }

    const status = await deps.chain.getSignatureStatus(row.transactionSignature);
    if (status) {
      // Only a finalized outcome is permanent; anything earlier can still fork.
      if (status.confirmationStatus !== "finalized") {
        result.inFlight += 1;
        continue;
      }
      if (status.err) {
        await deps.store.markFailed(
          row.id,
          "Transaction was rejected on-chain. No funds moved.",
        );
        result.failed += 1;
        deps.onEvent?.({ type: "failed", id: row.id, reason: "rejected_on_chain" });
      } else {
        await deps.store.markConfirmed(row.id, deps.now());
        result.confirmed += 1;
        deps.onEvent?.({
          type: "confirmed",
          id: row.id,
          signature: row.transactionSignature,
        });
      }
      continue;
    }

    if (finalizedHeight <= row.lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) {
      result.inFlight += 1;
      continue;
    }

    // Not found after expiry. That only proves the transfer never happened if
    // this RPC actually keeps history, so prove that with a known signature.
    if (historyVerified === null) {
      const probe = await deps.store.findConfirmedSignatureBefore(
        new Date(deps.now().getTime() - HISTORY_PROBE_MIN_AGE_MS),
      );
      historyVerified = probe
        ? (await deps.chain.getSignatureStatus(probe)) !== null
        : false;
    }
    if (!historyVerified) {
      await deps.store.markFailed(
        row.id,
        "Transaction not found after expiry, and this RPC could not prove it never landed. Check the signature on an explorer before retrying.",
      );
      result.failed += 1;
      deps.onEvent?.({ type: "failed", id: row.id, reason: "expiry_unverified" });
      continue;
    }
    if (row.attempts >= MAX_SEND_ATTEMPTS) {
      await deps.store.markFailed(
        row.id,
        `Transaction expired ${row.attempts} times without landing.`,
      );
      result.failed += 1;
      deps.onEvent?.({ type: "failed", id: row.id, reason: "attempts_exhausted" });
      continue;
    }
    await deps.store.returnToPending(
      row.id,
      "Transaction expired before landing; it will be re-signed.",
    );
    result.expired += 1;
    deps.onEvent?.({ type: "expired", id: row.id });
  }
}

/** Releases rewards that were only waiting for the caller to save a wallet. */
async function releaseWalletHolds(
  deps: PayoutCycleDeps,
  result: PayoutCycleResult,
): Promise<void> {
  const waiting = await deps.store.listHeldFor("no_payout_wallet", 100);
  for (const row of waiting) {
    const wallet = await deps.store.resolvePayoutWallet(row.callerId, row.guildId);
    if (wallet && decodeAddress(wallet)) {
      await deps.store.release(row.id);
      result.released += 1;
      deps.onEvent?.({ type: "released", id: row.id });
    }
  }
}

async function holdRow(
  deps: PayoutCycleDeps,
  result: PayoutCycleResult,
  id: number,
  reason: RewardHoldReason,
): Promise<void> {
  await deps.store.hold(id, reason);
  result.held += 1;
  deps.onEvent?.({ type: "held", id, reason });
}

async function sendPending(
  deps: PayoutCycleDeps,
  result: PayoutCycleResult,
): Promise<void> {
  const { config, store, chain, signer } = deps;
  const pending = await store.listByStatus("pending", MAX_SENDS_PER_CYCLE);
  if (!pending.length) return;

  if (config.problems.length) {
    result.blocker = "config_invalid";
    return;
  }

  const live = config.mode === "live";
  if (live) {
    if (await store.isPaused()) {
      result.blocker = "paused";
      return;
    }
    if (!signer) {
      result.blocker = "signer_unavailable";
      return;
    }
    if (signer.address !== config.expectedPayerAddress) {
      result.blocker = "signer_mismatch";
      return;
    }
  }

  const payerAddress = signer?.address ?? config.expectedPayerAddress;
  let outflow = live ? await store.outflowLamportsSince(new Date(deps.now().getTime() - DAY_MS)) : 0;
  let balance = live ? await chain.getBalance(signer!.address) : 0;

  for (const row of pending) {
    if (
      !Number.isSafeInteger(row.amountLamports) ||
      row.amountLamports <= 0 ||
      row.amountLamports > config.hardMaxLamports
    ) {
      await holdRow(deps, result, row.id, "above_hard_limit");
      continue;
    }
    if (!row.approvedByAdmin && row.amountLamports > config.autoMaxLamports) {
      await holdRow(deps, result, row.id, "above_auto_limit");
      continue;
    }

    const wallet = await store.resolvePayoutWallet(row.callerId, row.guildId);
    if (!wallet) {
      await holdRow(deps, result, row.id, "no_payout_wallet");
      continue;
    }
    if (!decodeAddress(wallet) || wallet === payerAddress) {
      await holdRow(deps, result, row.id, "invalid_payout_wallet");
      continue;
    }

    if (!live) {
      result.dryRun.push({
        id: row.id,
        lamports: row.amountLamports,
        payoutWallet: wallet,
      });
      continue;
    }

    if (outflow + row.amountLamports > config.dailyMaxLamports) {
      result.blocker = "daily_cap";
      break;
    }
    if (
      balance - row.amountLamports - TRANSFER_FEE_LAMPORTS <
      config.reserveLamports
    ) {
      result.blocker = "insufficient_balance";
      break;
    }
    // A transfer that leaves a brand-new account below rent is rejected.
    const recipientBalance = await chain.getBalance(wallet);
    if (recipientBalance + row.amountLamports < RENT_EXEMPT_MINIMUM_LAMPORTS) {
      await holdRow(deps, result, row.id, "below_rent_minimum");
      continue;
    }

    const { blockhash, lastValidBlockHeight } = await chain.getLatestBlockhash();
    const transfer = buildTransferTransaction({
      signer: signer!,
      recipient: wallet,
      lamports: row.amountLamports,
      recentBlockhash: blockhash,
    });
    // Re-read the signed bytes and refuse to send unless they say exactly
    // what this row says.
    const decoded = decodeTransferTransaction(transfer.base64);
    if (
      decoded.payer !== signer!.address ||
      decoded.recipient !== wallet ||
      decoded.lamports !== row.amountLamports ||
      decoded.signature !== transfer.signature
    ) {
      throw new Error("Signed transfer does not match the reward it was built for.");
    }

    const claimed = await store.claimForSending(row.id, {
      signature: transfer.signature,
      lastValidBlockHeight,
      payoutWallet: wallet,
      sentAt: deps.now(),
    });
    if (!claimed) continue;

    outflow += row.amountLamports;
    balance -= row.amountLamports + TRANSFER_FEE_LAMPORTS;
    result.sent += 1;
    result.sentLamports += row.amountLamports;
    try {
      await chain.sendTransaction(transfer.base64);
      deps.onEvent?.({
        type: "sent",
        id: row.id,
        signature: transfer.signature,
        lamports: row.amountLamports,
      });
    } catch {
      // The node may or may not have accepted it. The row stays `sending` and
      // reconciliation decides from the chain; it is never re-sent from here.
      deps.onEvent?.({ type: "broadcast_error", id: row.id });
    }
  }
}

/**
 * One full pass: settle in-flight rewards, release cleared holds, then send.
 * In `off` mode only settlement runs.
 */
export async function runPayoutCycle(
  deps: PayoutCycleDeps,
): Promise<PayoutCycleResult> {
  const result = emptyResult();
  await reconcileSending(deps, result);
  if (deps.config.mode === "off") {
    result.blocker = "mode_not_live";
    return result;
  }
  await releaseWalletHolds(deps, result);
  await sendPending(deps, result);
  if (deps.config.mode !== "live" && result.blocker === null) {
    result.blocker = "mode_not_live";
  }
  return result;
}
