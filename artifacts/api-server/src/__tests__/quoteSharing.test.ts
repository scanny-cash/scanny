import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { marketFixture } from "./marketFixture";

const mint = "M".repeat(32);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
