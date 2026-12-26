import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { marketFixture } from "./marketFixture";

const mint = "M".repeat(32);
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
