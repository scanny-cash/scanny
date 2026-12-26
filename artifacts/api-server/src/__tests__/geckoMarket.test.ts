import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("quote cooldowns and in-flight sharing", () => {
  const other = "N".repeat(32);
  const epoch = Date.parse("2026-06-01T12:00:00Z");
  const elapsed = () => Date.now() - epoch;
  const limited = (delay?: string) => new Response(null, {
    status: 429, headers: delay === undefined ? {} : { "Retry-After": delay },
  });
  const jupiter = (id: string) => Response.json([{ id, usdPrice: 2, liquidity: 1000 }]);

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(epoch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("pauses a pending Jupiter batch, allows Gecko and resumes exactly once", async () => {
    const { quotesFor } = await import("../services/marketData");
    const requests: number[] = [];
    const fallback: number[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("api.jup.ag")) {
        requests.push(elapsed());
        return requests.length === 1 ? limited("5") : jupiter(other);
      }
      fallback.push(elapsed());
      return Response.json(marketFixture(mint, 1, 5000));
    });
    const first = quotesFor([mint]);
    const rest = Array.from({ length: 29 }, (_, i) => other + String(i + 11).replaceAll("0", "X"));
    const second = quotesFor([other, ...rest]);
    // Both batches together exceed 30 mints. The second is
    // queued before the first response advertises its new retry window.
    await vi.advanceTimersByTimeAsync(40);
    expect((await first).get(mint)?.source).toBe("geckoterminal");
    const during = quotesFor([mint]);
    await vi.advanceTimersByTimeAsync(4999);
    expect((await during).get(mint)?.source).toBe("geckoterminal");
    expect(requests).toEqual([40]);
    expect(fallback).toEqual([40, 40]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await second).get(other)?.source).toBe("jupiter");
    await vi.advanceTimersByTimeAsync(6000);
    expect(requests).toEqual([40, 5040]);
  });

  it.each([
    ["HTTP date", new Date(epoch + 8000).toUTCString(), 8000],
    ["missing header", undefined, 60000],
    ["malformed header", "bad", 60000],
  ] as const)("blocks early Gecko scans with %s and admits a fresh lookup at expiry", async (_, header, wait) => {
    const { quotesFor, scanLinks } = await import("../services/marketData");
    const times: number[] = [];
    const feed: typeof fetch = async url => {
      if (String(url).includes("api.jup.ag")) return jupiter(mint);
      times.push(elapsed());
      return times.length === 1 ? limited(header) : Response.json(marketFixture(mint, 3, 4000));
    };
    const scan = () => quotesFor([mint], feed, "scan");
    expect((await scan()).get(mint)?.source).toBe("jupiter");
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect((await scan()).get(mint)?.source).toBe("jupiter");
    await scanLinks(mint, feed);
    expect(times).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await scan()).get(mint)?.priceUsd).toBe(3);
    expect(times).toEqual([0, wait]);
  });

  it("preserves the good pool and cools the provider when the migration lookup returns 429", async () => {
    const { quotesFor } = await import("../services/marketData");
    const good = marketFixture(mint, 1, 1000);
    const retired = marketFixture(other, 2, 1000, "B".repeat(32));
    retired.data[0]!.attributes.launchpad_details = {
      completed: true, migrated_destination_pool_address: "D".repeat(32),
    };
    retired.included[0]!.relationships.dex!.data.id = "pump-fun";
    const gecko: number[] = [];
    const feed: typeof fetch = async url => {
      if (String(url).includes("api.jup.ag")) return jupiter(other);
      gecko.push(elapsed());
      if (String(url).includes("/pools/multi/")) return limited("8");
      return Response.json({ data: [...good.data, ...retired.data], included: [...good.included, ...retired.included] });
    };
    const quotes = await quotesFor([mint, other], feed, "scan");
    expect([...quotes.keys()]).toEqual([mint]);
    await vi.advanceTimersByTimeAsync(7999);
    expect((await quotesFor([other], feed, "scan")).get(other)?.source).toBe("jupiter");
    expect(gecko).toEqual([0, 0]);
  });

  it("keeps previously completed batches when both providers throttle", async () => {
    const { quotesFor } = await import("../services/marketData");
    const ids = [mint, ...Array.from({ length: 30 }, (_, i) => other + String(i + 11).replaceAll("0", "X"))];
    const feed = vi.fn(async (url: Parameters<typeof fetch>[0]) =>
      String(url).includes(mint) ? jupiter(mint) : limited("9"));
    const result = await quotesFor(ids, feed);
    expect([...result.keys()]).toEqual([mint]);
    expect(feed).toHaveBeenCalledTimes(3);
    await expect(quotesFor([other], feed)).rejects.toThrow(/cooling down/);
    expect(feed).toHaveBeenCalledTimes(3);
  });

  it.each(["scan", "monitor", "outcomes"] as const)(
    "shares one in-flight %s lookup across ten callers and refreshes after success",
    async (purpose) => {
      const { quotesFor } = await import("../services/marketData");
      const lookup = () => quotesFor([mint], fetch, purpose);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let price = 1;
      const upstream = vi.fn(async (url: string) => {
        await held;
        return Response.json(url.includes("api.jup.ag")
          ? [{ id: mint, usdPrice: price, liquidity: 90000 }]
          : marketFixture(mint, price, 90000));
      });
      vi.stubGlobal("fetch", upstream);
      const pending = Array.from({ length: 9 }, lookup);
      await vi.advanceTimersByTimeAsync(100);
      expect(upstream).toHaveBeenCalled();
      pending.push(lookup()); // Another caller arrives after dispatch, before settlement.
      await vi.advanceTimersByTimeAsync(2200);
      release();
      const maps = await Promise.all(pending);
      expect(upstream).toHaveBeenCalledTimes(1);
      expect(new Set(maps).size).toBe(10);
      for (const map of maps) {
        expect(map.size).toBe(1);
        expect(map.get(mint)).toMatchObject({
          source: purpose === "scan" ? "geckoterminal" : "jupiter", priceUsd: 1,
        });
      }
      maps[0]!.clear();
      expect(maps[1]!.has(mint)).toBe(true);
      price = 2;
      const fresh = lookup();
      await vi.advanceTimersByTimeAsync(2200);
      expect((await fresh).get(mint)?.priceUsd).toBe(2);
      expect(upstream).toHaveBeenCalledTimes(2);
    },
  );

  it("clears a failed shared scan and fallback so the next scan can recover", async () => {
    const { quotesFor } = await import("../services/marketData");
    const upstream = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", upstream);
    const lookup = () => quotesFor([mint], fetch, "scan");
    const batch = Promise.allSettled(Array.from({ length: 10 }, lookup));
    await vi.advanceTimersByTimeAsync(2200);
    expect((await batch).every(r => r.status === "rejected")).toBe(true);
    expect(upstream).toHaveBeenCalledTimes(2); // One Gecko request and one Jupiter fallback.
    upstream.mockImplementation(async () => Response.json(marketFixture(mint, 3, 90000)));
    const fresh = lookup();
    await vi.advanceTimersByTimeAsync(2200);
    expect((await fresh).get(mint)?.priceUsd).toBe(3);
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it("shares pending token info separately from the price, then releases both", async () => {
    const { quotesFor, scanLinks } = await import("../services/marketData");
    const feed = vi.fn(async (url: Parameters<typeof fetch>[0]) =>
      String(url).endsWith("/info")
        ? Response.json({ data: { id: "solana_" + mint, attributes: { twitter_handle: "demo" } } })
        : Response.json(marketFixture(mint, 1, 5000)));
    const scan = () => Promise.all([quotesFor([mint], feed, "scan"), scanLinks(mint, feed)]);
    const results = await Promise.all(Array.from({ length: 10 }, scan));
    expect(feed).toHaveBeenCalledTimes(2);
    for (const [quotes, links] of results) {
      expect(quotes.get(mint)?.priceUsd).toBe(1);
      expect(links?.twitter).toBe("https://x.com/demo");
    }
    await scan();
    expect(feed).toHaveBeenCalledTimes(4);
  });

  it("registers shared work before the transport can re-enter", async () => {
    const { quotesFor } = await import("../services/marketData");
    let nested: ReturnType<typeof quotesFor> | undefined;
    let calls = 0;
    const feed: typeof fetch = async () => {
      if (++calls === 1) nested = quotesFor([mint], feed, "scan");
      return Response.json(marketFixture(mint, 1, 5000));
    };
    const result = await quotesFor([mint], feed, "scan");
    expect((await nested)?.get(mint)).toEqual(result.get(mint));
    expect(calls).toBe(1);
  });
});
