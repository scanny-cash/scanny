import { describe, expect, it, vi } from "vitest";
import { quotesFor, solUsd } from "../services/marketData";
import { fetchMarkets, parseMarkets } from "../services/geckoMarket";
import { marketFixture } from "./marketFixture";
import { fetchBatchTokenQuotes } from "../services/callOutcomeTracker";
import { normalizeTokenImageUrl } from "../services/pnlCard";
vi.mock("@workspace/db", () => ({ db: {} }));

const mint = "M".repeat(32);
const destination = "D".repeat(32);
function retired() {
  const old = marketFixture(mint, 0.0000025, 90000);
  old.data[0]!.attributes.launchpad_details = { completed: true, migrated_destination_pool_address: destination };
  old.included[0]!.relationships.dex!.data.id = "pump-fun";
  return old;
}
describe("market data", () => {
  it("resolves the destination while the top pool still points to the old curve", async () => {
    const calls: string[] = [];
    const feed: typeof fetch = async (url, options) => {
      expect(options?.redirect).toBe("error");
      expect(new URL(String(url)).hostname).toBe("api.geckoterminal.com");
      calls.push(String(url));
      return Response.json(calls.length === 1 ? retired() :
        { data: marketFixture(mint, 0.000049, 14244, destination).included });
    };
    const result = await fetchMarkets([mint, mint], feed);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatch("/pools/multi/" + destination);
    expect(result.get(mint)).toMatchObject({ pairAddress: destination, priceUsd: 0.000049, liquidityUsd: 14244 });
  });
  it("rejects a migrated token when the destination is absent or for another mint", async () => {
    expect(parseMarkets(retired(), [mint]).size).toBe(0);
    const wrong = marketFixture("B".repeat(32), 4, 900, destination);
    const result = await fetchMarkets([mint], async url =>
      Response.json(String(url).includes("/pools/") ? { data: wrong.included } : retired()));
    expect(result.size).toBe(0);
  });
  it("excludes absent liquidity or invalid prices from outcomes and refuses legacy images", async () => {
    for (const body of [marketFixture(mint, 1, null), marketFixture(mint, 0, 40), { data: [] }]) {
      expect((await fetchBatchTokenQuotes([mint], async () => Response.json(body))).size).toBe(0);
    }
    expect(normalizeTokenImageUrl("https://cdn.dexscreener.com/token.png")).toBeNull();
  });
  it("uses an independent SOL/USD ticker, rejecting stale or invalid rates", async () => {
    const get = (price: string, at = Date.now()) => solUsd(async input => {
      expect(String(input)).toBe("https://api.exchange.coinbase.com/products/SOL-USD/ticker");
      return Response.json({ price, time: new Date(at).toISOString() });
    });
    expect(await get("59")).toBe(59);
    await expect(get("NaN")).rejects.toThrow("unavailable");
    await expect(get("91", Date.now() - 130000)).rejects.toThrow("unavailable");
  });
  it("uses only the requested mint from Jupiter when the pool feed throttles", async () => {
    const fetcher: typeof fetch = async input => {
      if (new URL(String(input)).hostname === "api.geckoterminal.com") return new Response(null, { status: 429 });
      expect(String(input)).toBe("https://api.jup.ag/tokens/v2/search?query=" + mint);
      return Response.json([{ id: "other", usdPrice: 99, liquidity: 60 },
        { id: mint, usdPrice: 0.05, liquidity: 5000, graduatedPool: destination, stats5m: { buyVolume: 10, sellVolume: 5 } }]);
    };
    const result = await quotesFor([mint], fetcher, "scan");
    expect(result.size).toBe(1);
    expect(result.get(mint)).toMatchObject({ source: "jupiter", pairAddress: destination, priceUsd: 0.05, volume: { m5: 15 } });
  });
  it("deduplicates, batches and propagates rate limits without a fallback provider", async () => {
    const mints = Array.from({ length: 31 }, (_, i) => mint + (i+11).toString().replaceAll("0","X"));
    const get = vi.fn(async () => Response.json({ data: [] }));
    await fetchMarkets([...mints, mint, mint], get);
    expect(get).toHaveBeenCalledTimes(2);
    await expect(fetchMarkets([mint], async () => new Response(null, { status: 429 }))).rejects.toThrow("429");
  });
});

it("coalesces simultaneous scanner requests without sharing another mint's price", async () => {
  const { jupiterQueue } = await import("../services/marketData");
  const other = "N".repeat(32);
  const fetcher = vi.fn(async () => Response.json([
    { id: mint, liquidity: 100, usdPrice: 1 }, { id: other, liquidity: 200, usdPrice: 2 },
  ]));
  const request = jupiterQueue(fetcher);
  const results = await Promise.all(Array.from({ length: 15 }, (_, i) => request([i % 2 ? mint : other])));
  expect(fetcher).toHaveBeenCalledTimes(1);
  results.forEach((items, i) => {
    expect(items).toHaveLength(1);
    expect(items[0]?.priceUsd).toBe(i % 2 ? 1 : 2);
  });
});
