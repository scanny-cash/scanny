/**
 * Caller reward payout rules
 * ==========================
 * Pure configuration and arithmetic for automated caller rewards: which closed
 * trading positions earn a reward, how much, and whether a reward may be sent
 * without a person approving it. No database, network, or key access here.
 */

import { decodeAddress, LAMPORTS_PER_SOL } from "./solanaTransfer";

export type RewardPayoutMode = "off" | "dry_run" | "live";

export type RewardPayoutStatus =
  | "pending"
  | "held"
  | "sending"
  | "confirmed"
  | "failed"
  | "cancelled";

export type RewardHoldReason =
  | "caller_not_monetized"
  | "below_minimum"
  | "above_auto_limit"
  | "above_hard_limit"
  | "no_payout_wallet"
  | "invalid_payout_wallet"
  | "below_rent_minimum"
  | "manual_hold";

export interface RewardPayoutConfig {
  mode: RewardPayoutMode;
  /** Only positions closed at or after this instant ever earn an automated reward. */
  startAt: Date | null;
  shareBps: number;
  minLamports: number;
  /** Largest reward sent without an admin approving it. */
  autoMaxLamports: number;
  /** Largest reward that can be sent at all, approved or not. */
  hardMaxLamports: number;
  /** Rolling 24-hour ceiling across every automated reward. */
  dailyMaxLamports: number;
  /** Balance that must remain in the payout wallet after a send. */
  reserveLamports: number;
  /** How long a position must stay closed before it is accrued. */
  settleMs: number;
  /** The address the configured secret key must resolve to. */
  expectedPayerAddress: string | null;
  /** Reasons the configuration cannot be used to send. Empty when sendable. */
  problems: string[];
}

const DEFAULTS = {
  shareBps: 5_000,
  minSol: 0.01,
  autoMaxSol: 1,
  hardMaxSol: 10,
  dailyMaxSol: 5,
  reserveSol: 0.05,
  settleMinutes: 15,
} as const;

function readSolAmount(
  env: NodeJS.ProcessEnv,
  name: string,
  fallbackSol: number,
  problems: string[],
): number {
  const raw = env[name]?.trim();
  if (!raw) return Math.round(fallbackSol * LAMPORTS_PER_SOL);
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000) {
    problems.push(`${name} is not a valid SOL amount.`);
    return Math.round(fallbackSol * LAMPORTS_PER_SOL);
  }
  return Math.round(value * LAMPORTS_PER_SOL);
}

export function readRewardPayoutConfig(
  env: NodeJS.ProcessEnv = process.env,
): RewardPayoutConfig {
  const problems: string[] = [];

  const rawMode = env["REWARD_PAYOUTS_MODE"]?.trim().toLowerCase() || "off";
  let mode: RewardPayoutMode = "off";
  if (rawMode === "off" || rawMode === "dry_run" || rawMode === "live") {
    mode = rawMode;
  } else {
    problems.push("REWARD_PAYOUTS_MODE must be off, dry_run, or live.");
  }

  let startAt: Date | null = null;
  const rawStart = env["REWARD_PAYOUTS_START_AT"]?.trim();
  if (rawStart) {
    const parsed = new Date(rawStart);
    // Require an explicit zone so a bare local time cannot shift the cutoff.
    if (
      Number.isNaN(parsed.getTime()) ||
      !/(?:Z|[+-]\d{2}:\d{2})$/.test(rawStart)
    ) {
      problems.push(
        "REWARD_PAYOUTS_START_AT must be an ISO-8601 time with a zone, e.g. 2026-12-26T00:00:00Z.",
      );
    } else {
      startAt = parsed;
    }
  } else if (mode !== "off") {
    problems.push(
      "REWARD_PAYOUTS_START_AT is required so positions already paid by hand are never paid again.",
    );
  }

  let shareBps: number = DEFAULTS.shareBps;
  const rawShare = env["REWARD_PAYOUTS_SHARE_BPS"]?.trim();
  if (rawShare) {
    const parsed = Number(rawShare);
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 10_000) {
      problems.push("REWARD_PAYOUTS_SHARE_BPS must be a whole number from 1 to 10000.");
    } else {
      shareBps = parsed;
    }
  }

  let settleMs: number = DEFAULTS.settleMinutes * 60_000;
  const rawSettle = env["REWARD_PAYOUTS_SETTLE_MINUTES"]?.trim();
  if (rawSettle) {
    const parsed = Number(rawSettle);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 7 * 24 * 60) {
      problems.push("REWARD_PAYOUTS_SETTLE_MINUTES must be between 1 and 10080.");
    } else {
      settleMs = Math.round(parsed * 60_000);
    }
  }

  const minLamports = readSolAmount(env, "REWARD_PAYOUTS_MIN_SOL", DEFAULTS.minSol, problems);
  const autoMaxLamports = readSolAmount(env, "REWARD_PAYOUTS_AUTO_MAX_SOL", DEFAULTS.autoMaxSol, problems);
  const hardMaxLamports = readSolAmount(env, "REWARD_PAYOUTS_HARD_MAX_SOL", DEFAULTS.hardMaxSol, problems);
  const dailyMaxLamports = readSolAmount(env, "REWARD_PAYOUTS_DAILY_MAX_SOL", DEFAULTS.dailyMaxSol, problems);
  const reserveLamports = readSolAmount(env, "REWARD_PAYOUTS_RESERVE_SOL", DEFAULTS.reserveSol, problems);
  if (autoMaxLamports > hardMaxLamports) {
    problems.push("REWARD_PAYOUTS_AUTO_MAX_SOL cannot exceed REWARD_PAYOUTS_HARD_MAX_SOL.");
  }

  let expectedPayerAddress: string | null = null;
  const rawPayer = env["REWARD_PAYOUT_WALLET_ADDRESS"]?.trim();
  if (rawPayer) {
    if (decodeAddress(rawPayer)) expectedPayerAddress = rawPayer;
    else problems.push("REWARD_PAYOUT_WALLET_ADDRESS is not a valid Solana address.");
  } else if (mode === "live") {
    problems.push(
      "REWARD_PAYOUT_WALLET_ADDRESS is required in live mode so the wrong key can never pay.",
    );
  }

  return {
    mode,
    startAt,
    shareBps,
    minLamports,
    autoMaxLamports,
    hardMaxLamports,
    dailyMaxLamports,
    reserveLamports,
    settleMs,
    expectedPayerAddress,
    problems,
  };
}

export interface AccrualPosition {
  walletAddress: string;
  mint: string;
  status: "open" | "closed";
  matchedCallId: number | null;
  firstBuyAt: Date;
  closedAt: Date | null;
  realizedPnlSol: number | null;
  totalFeeLamports: number;
}

export interface AccrualCall {
  id: number;
  callerId: number;
  guildId: string;
}

export interface RewardAccrual {
  positionKey: string;
  tradingWallet: string;
  mint: string;
  positionFirstBuyAt: Date;
  positionClosedAt: Date;
  callId: number;
  callerId: number;
  guildId: string;
  realizedPnlLamports: number;
  feeLamports: number;
  netProfitLamports: number;
  shareBps: number;
  amountLamports: number;
}

/** Stable identity of one round-trip position; the ledger's idempotency key. */
export function rewardPositionKey(
  walletAddress: string,
  mint: string,
  firstBuyAt: Date,
): string {
  return `${walletAddress}:${mint}:${firstBuyAt.toISOString()}`;
}

/**
 * Turns closed, call-matched, profitable SOL positions into reward accruals.
 * Network fees are taken out of the profit before the caller's share is
 * applied, and the share is rounded down so the vault never overpays.
 */
export function computeRewardAccruals(
  positions: AccrualPosition[],
  callsById: ReadonlyMap<number, AccrualCall>,
  config: Pick<RewardPayoutConfig, "startAt" | "shareBps" | "settleMs">,
  now: Date,
): RewardAccrual[] {
  if (!config.startAt) return [];
  const accruals: RewardAccrual[] = [];
  const seen = new Set<string>();
  for (const position of positions) {
    if (position.status !== "closed" || !position.closedAt) continue;
    if (position.closedAt.getTime() < config.startAt.getTime()) continue;
    if (now.getTime() - position.closedAt.getTime() < config.settleMs) continue;
    if (position.matchedCallId === null) continue;
    const call = callsById.get(position.matchedCallId);
    if (!call) continue;
    // Positions that touched USDC/USDT have no SOL-denominated result.
    if (position.realizedPnlSol === null || !Number.isFinite(position.realizedPnlSol)) {
      continue;
    }
    const realizedPnlLamports = Math.round(position.realizedPnlSol * LAMPORTS_PER_SOL);
    const feeLamports = Math.max(0, Math.round(position.totalFeeLamports));
    const netProfitLamports = realizedPnlLamports - feeLamports;
    if (!Number.isSafeInteger(netProfitLamports) || netProfitLamports <= 0) continue;
    const amountLamports = Math.floor((netProfitLamports * config.shareBps) / 10_000);
    if (amountLamports <= 0) continue;

    const positionKey = rewardPositionKey(
      position.walletAddress,
      position.mint,
      position.firstBuyAt,
    );
    if (seen.has(positionKey)) continue;
    seen.add(positionKey);
    accruals.push({
      positionKey,
      tradingWallet: position.walletAddress,
      mint: position.mint,
      positionFirstBuyAt: position.firstBuyAt,
      positionClosedAt: position.closedAt,
      callId: call.id,
      callerId: call.callerId,
      guildId: call.guildId,
      realizedPnlLamports,
      feeLamports,
      netProfitLamports,
      shareBps: config.shareBps,
      amountLamports,
    });
  }
  return accruals;
}

/** Where a newly accrued reward starts: ready to send, or waiting on a person. */
export function initialRewardDisposition(
  amountLamports: number,
  callerMonetized: boolean,
  config: Pick<
    RewardPayoutConfig,
    "minLamports" | "autoMaxLamports" | "hardMaxLamports"
  >,
): { status: "pending" } | { status: "held"; holdReason: RewardHoldReason } {
  if (!callerMonetized) return { status: "held", holdReason: "caller_not_monetized" };
  if (amountLamports > config.hardMaxLamports) {
    return { status: "held", holdReason: "above_hard_limit" };
  }
  if (amountLamports > config.autoMaxLamports) {
    return { status: "held", holdReason: "above_auto_limit" };
  }
  if (amountLamports < config.minLamports) {
    return { status: "held", holdReason: "below_minimum" };
  }
  return { status: "pending" };
}

export function lamportsToSol(lamports: number): number {
  return lamports / LAMPORTS_PER_SOL;
}
