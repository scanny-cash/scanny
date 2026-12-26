import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));

import { alertKinds, selectTokenQuotes } from "../services/openPositionMonitor";

describe("position quote alerts", () => {
  it("warns on a 25% drawdown from entry or any later peak, even without a prior rally", () => {
    const observed = { entryPriceUsd: 100, previousLiquidityUsd: null, liquidityUsd: 10_000 };
    expect(alertKinds({ ...observed, currentPriceUsd: 75, peakPriceUsd: 75 })).toEqual(["trailing_25pct"]);
    expect(alertKinds({ ...observed, currentPriceUsd: 90, peakPriceUsd: 120 })).toEqual(["trailing_25pct"]);
    expect(alertKinds({ ...observed, currentPriceUsd: 90.01, peakPriceUsd: 120 })).toEqual([]);
  });

  it("fires each reached rung and detects a real drawdown and liquidity drain", () => {
    expect(alertKinds({ entryPriceUsd: 1, currentPriceUsd: 2.1, peakPriceUsd: 2.1,
      previousLiquidityUsd: 50_000, liquidityUsd: 50_000 })).toEqual(["tp_1.5x", "tp_2x"]);
    expect(alertKinds({ entryPriceUsd: 1, currentPriceUsd: 2.1, peakPriceUsd: 3,
      previousLiquidityUsd: 50_000, liquidityUsd: 28_000 })).toEqual([
      "tp_1.5x", "tp_2x", "trailing_25pct", "liquidity_drain_40pct",
    ]);
    expect(alertKinds({ entryPriceUsd: 1, currentPriceUsd: 1.1, peakPriceUsd: 1.2,
      previousLiquidityUsd: 50_000, liquidityUsd: 30_000 })).toEqual([]);
  });

  it("uses the deepest valid Solana base-token pair and rejects unrelated or malformed quotes", () => {
    const quotes = selectTokenQuotes(["mint-a"], [
      { chainId: "ethereum", baseToken: { address: "mint-a" }, priceUsd: "100", liquidity: { usd: 1_000_000 } },
      { chainId: "solana", baseToken: { address: "mint-a" }, priceUsd: "2", liquidity: { usd: 5_000 } },
      { chainId: "solana", baseToken: { address: "mint-a" }, priceUsd: "1.5", liquidity: { usd: 10_000 }, pairAddress: "deep" },
      { chainId: "solana", baseToken: { address: "mint-b" }, priceUsd: "3", liquidity: { usd: 100_000 } },
      { chainId: "solana", baseToken: { address: "mint-a" }, priceUsd: "NaN", liquidity: { usd: 200_000 } },
    ]);
    expect(quotes.size).toBe(1);
    expect(quotes.get("mint-a")).toMatchObject({ priceUsd: 1.5, liquidityUsd: 10_000, pairAddress: "deep" });
  });
});
