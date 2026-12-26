import { describe, expect, it, vi } from "vitest";
import { fetchMarkets, parseMarkets, solUsd } from "../services/geckoMarket";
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
  it("prices SOL from its token record, never an unrelated base token", async () => {
    const sol = marketFixture(mint, 59, 4000, destination, true);
    expect(await solUsd(mint, async () => Response.json(sol))).toBe(59);
    sol.data[0]!.attributes.price_usd = "NaN";
    await expect(solUsd(mint, async () => Response.json(sol))).rejects.toThrow("unavailable");
  });
  it("deduplicates, batches and propagates rate limits without a fallback provider", async () => {
    const mints = Array.from({ length: 31 }, (_, i) => mint + (i+11).toString().replaceAll("0","X"));
    const get = vi.fn(async () => Response.json({ data: [] }));
    await fetchMarkets([...mints, mint, mint], get);
    expect(get).toHaveBeenCalledTimes(2);
    await expect(fetchMarkets([mint], async () => new Response(null, { status: 429 }))).rejects.toThrow("429");
  });
});
