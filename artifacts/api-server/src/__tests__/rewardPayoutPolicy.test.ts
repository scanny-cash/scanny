import { describe, expect, it } from "vitest";
import {
  computeRewardAccruals,
  initialRewardDisposition,
  readRewardPayoutConfig,
  rewardPositionKey,
  type AccrualCall,
  type AccrualPosition,
} from "../services/rewardPayoutPolicy";

const WALLET = "9C6hybhQ6Aycep9jaUnP6uL9ZYvDjUp1aSkFWPUFJtpj";
const START = new Date("2026-12-26T00:00:00Z");
const NOW = new Date("2026-12-27T00:00:00Z");
const RULES = { startAt: START, shareBps: 5_000, settleMs: 15 * 60_000 };

function position(overrides: Partial<AccrualPosition> = {}): AccrualPosition {
  return {
    walletAddress: WALLET,
    mint: "MintA",
    status: "closed",
    matchedCallId: 1,
    firstBuyAt: new Date("2026-12-26T01:00:00Z"),
    closedAt: new Date("2026-12-26T02:00:00Z"),
    realizedPnlSol: 2,
    totalFeeLamports: 20_000,
    ...overrides,
  };
}

const CALLS = new Map<number, AccrualCall>([
  [1, { id: 1, callerId: 10, guildId: "guild-a" }],
  [2, { id: 2, callerId: 11, guildId: "guild-b" }],
]);

describe("reward payout configuration", () => {
  it("is off and inert when nothing is configured", () => {
    const config = readRewardPayoutConfig({});
    expect(config.mode).toBe("off");
    expect(config.problems).toEqual([]);
    expect(config.startAt).toBeNull();
    expect(config.shareBps).toBe(5_000);
  });

  it("requires a start time and payout address before going live", () => {
    const config = readRewardPayoutConfig({ REWARD_PAYOUTS_MODE: "live" });
    expect(config.mode).toBe("live");
    expect(config.problems.join(" ")).toMatch(/REWARD_PAYOUTS_START_AT/);
    expect(config.problems.join(" ")).toMatch(/REWARD_PAYOUT_WALLET_ADDRESS/);
  });

  it("accepts a complete live configuration", () => {
    const config = readRewardPayoutConfig({
      REWARD_PAYOUTS_MODE: "LIVE",
      REWARD_PAYOUTS_START_AT: "2026-12-26T00:00:00Z",
      REWARD_PAYOUT_WALLET_ADDRESS: WALLET,
      REWARD_PAYOUTS_SHARE_BPS: "4000",
      REWARD_PAYOUTS_MIN_SOL: "0.02",
      REWARD_PAYOUTS_AUTO_MAX_SOL: "0.5",
      REWARD_PAYOUTS_DAILY_MAX_SOL: "3",
      REWARD_PAYOUTS_SETTLE_MINUTES: "30",
    });
    expect(config.problems).toEqual([]);
    expect(config.mode).toBe("live");
    expect(config.startAt?.toISOString()).toBe("2026-12-26T00:00:00.000Z");
    expect(config.shareBps).toBe(4_000);
    expect(config.minLamports).toBe(20_000_000);
    expect(config.autoMaxLamports).toBe(500_000_000);
    expect(config.dailyMaxLamports).toBe(3_000_000_000);
    expect(config.settleMs).toBe(30 * 60_000);
    expect(config.expectedPayerAddress).toBe(WALLET);
  });

  it("reports every invalid value instead of guessing", () => {
    const config = readRewardPayoutConfig({
      REWARD_PAYOUTS_MODE: "yes",
      REWARD_PAYOUTS_START_AT: "2026-12-26 00:00",
      REWARD_PAYOUT_WALLET_ADDRESS: "nope",
      REWARD_PAYOUTS_SHARE_BPS: "50.5",
      REWARD_PAYOUTS_MIN_SOL: "-1",
      REWARD_PAYOUTS_AUTO_MAX_SOL: "20",
      REWARD_PAYOUTS_SETTLE_MINUTES: "0",
    });
    expect(config.mode).toBe("off");
    expect(config.startAt).toBeNull();
    expect(config.expectedPayerAddress).toBeNull();
    expect(config.problems).toHaveLength(7);
  });
});

describe("reward accrual", () => {
  it("pays the share of profit after network fees, rounded down", () => {
    const [accrual] = computeRewardAccruals([position()], CALLS, RULES, NOW);
    expect(accrual).toMatchObject({
      positionKey: `${WALLET}:MintA:2026-12-26T01:00:00.000Z`,
      callId: 1,
      callerId: 10,
      guildId: "guild-a",
      realizedPnlLamports: 2_000_000_000,
      feeLamports: 20_000,
      netProfitLamports: 1_999_980_000,
      shareBps: 5_000,
      amountLamports: 999_990_000,
    });

    const [odd] = computeRewardAccruals(
      [position({ realizedPnlSol: 0.000000003, totalFeeLamports: 0 })],
      CALLS,
      RULES,
      NOW,
    );
    // 3 lamports of profit at 50% is 1.5: the caller gets 1, never 2.
    expect(odd?.amountLamports).toBe(1);
  });

  it("accrues nothing without a start time", () => {
    expect(
      computeRewardAccruals([position()], CALLS, { ...RULES, startAt: null }, NOW),
    ).toEqual([]);
  });

  it("skips positions that are not a settled, call-matched SOL profit", () => {
    const skipped: AccrualPosition[] = [
      position({ status: "open", closedAt: null }),
      position({ closedAt: new Date("2026-12-25T23:59:59Z") }), // before start
      position({ closedAt: new Date(NOW.getTime() - 60_000) }), // not settled yet
      position({ matchedCallId: null }),
      position({ matchedCallId: 999 }), // unknown call
      position({ realizedPnlSol: null }), // stablecoin leg
      position({ realizedPnlSol: Number.NaN }),
      position({ realizedPnlSol: -1 }),
      position({ realizedPnlSol: 0 }),
      position({ realizedPnlSol: 0.00001, totalFeeLamports: 10_000 }), // fees eat it
    ];
    expect(computeRewardAccruals(skipped, CALLS, RULES, NOW)).toEqual([]);
  });

  it("includes a position closed exactly at the start time", () => {
    const accruals = computeRewardAccruals(
      [position({ closedAt: new Date(START) })],
      CALLS,
      RULES,
      NOW,
    );
    expect(accruals).toHaveLength(1);
  });

  it("produces one accrual per position even if a position is listed twice", () => {
    const accruals = computeRewardAccruals(
      [position(), position(), position({ mint: "MintB", matchedCallId: 2 })],
      CALLS,
      RULES,
      NOW,
    );
    expect(accruals.map((accrual) => accrual.positionKey)).toEqual([
      rewardPositionKey(WALLET, "MintA", new Date("2026-12-26T01:00:00Z")),
      rewardPositionKey(WALLET, "MintB", new Date("2026-12-26T01:00:00Z")),
    ]);
    expect(accruals[1]).toMatchObject({ callerId: 11, guildId: "guild-b" });
  });
});

describe("initial reward disposition", () => {
  const limits = {
    minLamports: 10_000_000,
    autoMaxLamports: 1_000_000_000,
    hardMaxLamports: 10_000_000_000,
  };

  it("queues an in-range reward for a monetized caller", () => {
    expect(initialRewardDisposition(500_000_000, true, limits)).toEqual({ status: "pending" });
    expect(initialRewardDisposition(10_000_000, true, limits)).toEqual({ status: "pending" });
    expect(initialRewardDisposition(1_000_000_000, true, limits)).toEqual({ status: "pending" });
  });

  it("holds everything else for a person", () => {
    expect(initialRewardDisposition(500_000_000, false, limits)).toEqual({
      status: "held",
      holdReason: "caller_not_monetized",
    });
    expect(initialRewardDisposition(9_999_999, true, limits)).toEqual({
      status: "held",
      holdReason: "below_minimum",
    });
    expect(initialRewardDisposition(1_000_000_001, true, limits)).toEqual({
      status: "held",
      holdReason: "above_auto_limit",
    });
    expect(initialRewardDisposition(10_000_000_001, true, limits)).toEqual({
      status: "held",
      holdReason: "above_hard_limit",
    });
  });
});
