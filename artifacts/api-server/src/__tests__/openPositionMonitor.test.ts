import { marketFixture } from "./marketFixture";
import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));

import { alertKinds, fetchQuotes } from "../services/openPositionMonitor";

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

  it("rejects a wrong mint and uses the deepest eligible pool", async () => {
    const mint = "B".repeat(32);
    const body = marketFixture(mint, 2, 5000);
    const deep = marketFixture(mint, 1.5, 10000, "C".repeat(32));
    body.included.push(...deep.included);
    body.data[0]!.relationships.top_pools.data.push(...deep.data[0]!.relationships.top_pools.data);
    const quotes = await fetchQuotes([mint], async () => Response.json(body));
    expect(quotes.get(mint)).toMatchObject({ priceUsd: 1.5, liquidityUsd: 10000, pairAddress: "C".repeat(32) });
    expect((await fetchQuotes(["E".repeat(32)], async () => Response.json(body))).size).toBe(0);
  });
});
