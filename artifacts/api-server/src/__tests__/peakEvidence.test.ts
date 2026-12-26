import { describe, expect, it, vi } from "vitest";
import { fetchBatchTokenQuotes } from "../services/callOutcomeTracker";
import { tradedPoolMinutes } from "../services/geckoMarket";
import { quotesFor } from "../services/marketData";
import { marketFixture } from "./marketFixture";

vi.mock("@workspace/db", () => ({ db: {} }));

const mint = "M".repeat(32);
const other = "N".repeat(32);
const pool = "P".repeat(32);
const minute = 1_740_000_000;
const start = minute * 1000 + 1;
const end = start + 300_000;
const feed = (rows: number[][], base = mint) => Response.json({
  meta: { base: { address: base }, quote: { address: other } },
  data: { attributes: { ohlcv_list: rows } },
});

describe("independent pool price evidence", () => {
  it("keeps only whole post-call minutes with trades and valid USD prices", async () => {
    const data = await tradedPoolMinutes(mint, pool, start, end, async url => {
      const request = new URL(String(url));
      expect(request.pathname).toMatch("/pools/" + pool + "/ohlcv/minute");
      expect(request.searchParams.get("token")).toBe(mint);
      expect(request.searchParams.get("before_timestamp")).toBe(String(minute + 299));
      return feed([
        [minute + 300, 1, 50, 1, 1, 90], // outside the window
        [minute + 240, 1, 2, 1, 1, 0], // no trades
        [minute + 180, 3, 1, 1, 1, 4], // high below open
        [minute + 120, 0.000007129, 0.00001361425, 0.000007, 0.0000127, 610],
        [minute + 60, 0.000007129, 0.000008, 0.000007, 0.0000079, 20],
        [minute, 1, 100, 1, 1, 90], // may predate the call
      ]);
    });
    expect(data.map(c => c.startSec)).toEqual([minute + 60, minute + 120]);
    expect(data[1]!.highUsd / 0.000007129).toBeCloseTo(1.91, 2);
  });

  it("does not turn wrong-token, conflicting or unavailable data into misses", async () => {
    const row = [minute + 60, 1, 2, 1, 2, 5];
    await expect(tradedPoolMinutes(mint, pool, start, end, async () => feed([row], other))).rejects.toThrow("mint");
    await expect(tradedPoolMinutes(mint, pool, start, end, async () =>
      feed([row, [minute + 60, 1, 3, 1, 2, 5]]))).rejects.toThrow("Conflicting");
    await expect(tradedPoolMinutes(mint, pool, start, end, async () =>
      new Response(null, { status: 429 }))).rejects.toThrow("429");
    expect(await tradedPoolMinutes(mint, pool, start, end, async () => feed([]))).toEqual([]);
    await expect(tradedPoolMinutes(mint, "../bad", start, end)).rejects.toThrow("Invalid");
  });

  it("pages a full day with no overlap or gap", async () => {
    const pages: number[][] = [];
    const t = minute * 1000;
    await tradedPoolMinutes(mint, pool, t, t + 86_400_000, async url => {
      const params = new URL(String(url)).searchParams;
      pages.push([Number(params.get("limit")), Number(params.get("before_timestamp"))]);
      return feed([]);
    });
    expect(pages).toEqual([[1000, minute + 59_999], [440, minute + 86_399]]);
  });
});

describe("outcome quote coverage", () => {
  it("fills only missing or illiquid mints without replacing good primary quotes", async () => {
    const requests: string[] = [];
    const results = await fetchBatchTokenQuotes([mint, other, other], async url => {
      requests.push(String(url));
      if (requests.length === 1) return Response.json([
        { id: mint, usdPrice: 2, liquidity: 40 },
        { id: other, usdPrice: 100, liquidity: 0 },
      ]);
      return Response.json(marketFixture(other, 3, 50));
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain("multi/" + other + "?");
    expect(results.get(mint)).toMatchObject({ priceUsd: 2, liquidityUsd: 40 });
    expect(results.get(other)).toMatchObject({ priceUsd: 3, liquidityUsd: 50 });
  });

  it("keeps a partial batch when the second provider is unavailable", async () => {
    const results = await fetchBatchTokenQuotes([mint, other], async url =>
      String(url).includes("api.jup.ag") ? Response.json([{ id: mint, usdPrice: 3, liquidity: 40 }])
        : new Response(null, { status: 429 }));
    expect([...results.keys()]).toEqual([mint]);
  });

  it("limits extra requests to one batch and leaves the open-position monitor unchanged", async () => {
    const mints = Array.from({ length: 65 }, (_, i) => mint + String(i + 11).replaceAll("0", "X"));
    const fetcher = vi.fn(async (url: Parameters<typeof fetch>[0]) => String(url).includes("api.jup.ag")
      ? Response.json([]) : Response.json({ data: [] }));
    expect((await fetchBatchTokenQuotes(mints, fetcher)).size).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(4);
    fetcher.mockClear();
    await quotesFor(mints, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
