import { fetchMarkets, type Market, tokenLinks } from "./geckoMarket";
import { recordOperationSignal } from "./operationsHealth";

type Stats = { buyVolume?: number; sellVolume?: number; numBuys?: number; numSells?: number; priceChange?: number };
type JupiterToken = {
  id: string; symbol: string; name: string; usdPrice: number; liquidity: number;
  mcap?: number; fdv?: number; graduatedPool?: string; graduatedAt?: string; launchpad?: string;
  firstPool?: { createdAt?: string }; stats5m?: Stats; stats1h?: Stats; stats6h?: Stats; stats24h?: Stats;
};
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
function volume(stats?: Stats) {
  if (stats?.buyVolume == null || stats.sellVolume == null) return;
  const total = stats.buyVolume + stats.sellVolume;
  return Number.isFinite(total) && total >= 0 ? total : undefined;
}
function positive(value?: number) {
  return value && Number.isFinite(value) && value > 0 ? value : undefined;
}
type Quote = Omit<Market, "pairAddress"> & { pairAddress?: string; source: "jupiter" | "geckoterminal" };
function jupiterMarket(token: JupiterToken): Quote {
  const pairAddress = token.graduatedPool && address.test(token.graduatedPool) ? token.graduatedPool : undefined;
  const created = Date.parse(token.graduatedAt ?? token.firstPool?.createdAt ?? "");
  return {
    mint: token.id, priceUsd: token.usdPrice, liquidityUsd: token.liquidity, source: "jupiter",
    pairAddress, symbol: token.symbol, name: token.name, imageUrl: undefined, isBase: true,
    pairCreatedAt: Number.isFinite(created) ? created : undefined,
    dexId: token.launchpad === "pump.fun" ? (pairAddress ? "pumpswap" : "pump-fun") : undefined,
    tokenPriceUsd: token.usdPrice, marketCap: positive(token.mcap), fdv: positive(token.fdv),
    volume: { m5: volume(token.stats5m), h1: volume(token.stats1h), h6: volume(token.stats6h), h24: volume(token.stats24h) },
    priceChange: { m5: token.stats5m?.priceChange, h1: token.stats1h?.priceChange,
      h6: token.stats6h?.priceChange, h24: token.stats24h?.priceChange },
    txns: { m5: { buys: token.stats5m?.numBuys, sells: token.stats5m?.numSells },
      h24: { buys: token.stats24h?.numBuys, sells: token.stats24h?.numSells } },
  };
}

// Space starts across the scanner and background workers on the keyless tier.
let nextRequest = 0;
async function jupiterBatch(batch: string[], fetcher: typeof fetch) {
  if (fetcher === fetch) {
    const now = Date.now();
    const delay = Math.max(0, nextRequest - now);
    if (delay > 6500) throw new Error("Market quote queue full");
    nextRequest = now + delay + 2100;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
  }
  const response = await fetcher("https://api.jup.ag/tokens/v2/search?query=" + batch.join(","),
    { redirect: "error", signal: AbortSignal.timeout(4500) });
  if (!response.ok) throw new Error("Jupiter market HTTP " + response.status);
  const tokens = await response.json() as JupiterToken[];
  if (!Array.isArray(tokens)) throw new Error("Invalid Jupiter markets");
  return tokens.filter(t => t && batch.includes(t.id) && positive(t.usdPrice) && positive(t.liquidity)).map(jupiterMarket);
}

let retryGeckoAt = 0;
async function geckoBatch(batch: string[], fetcher: typeof fetch): Promise<Quote[]> {
  if (fetcher === fetch && Date.now() < retryGeckoAt) throw new Error("GeckoTerminal cooling down");
  try {
    const results = await fetchMarkets(batch, fetcher);
    recordOperationSignal("geckoTerminal", true);
    return Array.from(results.values(), m => ({ ...m, source: "geckoterminal" }));
  } catch (error) {
    if (fetcher === fetch && String(error).includes("429")) retryGeckoAt = Date.now() + 60000;
    recordOperationSignal("geckoTerminal", false, "Provider request failed.");
    throw error;
  }
}

export function scanLinks(mint: string, fetcher: typeof fetch) {
  return Date.now() < retryGeckoAt ? undefined : tokenLinks(mint, fetcher);
}

// Interactive scans prefer pool-specific data. Background refreshes are batched
// separately so a busy 24-hour watchlist cannot exhaust the scanner's quota.
export async function quotesFor(mints: string[], fetcher = fetch, scan = false) {
  const unique = [...new Set(mints.filter(m => address.test(m)))];
  const quotes = new Map<string, Quote>();
  let failure: unknown;
  for (let i = 0; i < unique.length; i += 30) {
    const batch = unique.slice(i, i + 30);
    try {
      const items = scan
        ? await geckoBatch(batch, fetcher).catch(() => jupiterBatch(batch, fetcher))
        : await jupiterBatch(batch, fetcher).catch(() => geckoBatch(batch, fetcher));
      for (const item of items) if (item.liquidityUsd) quotes.set(item.mint, item);
    } catch (error) {
      failure = error;
      // Keep completed batches, especially the due checkpoints at the front.
      if (String(error).includes("cooling down") || String(error).includes("429")) break;
    }
  }
  if (failure && !quotes.size) throw failure;
  return quotes;
}

export async function solUsd(fetcher = fetch) {
  const response = await fetcher("https://api.exchange.coinbase.com/products/SOL-USD/ticker",
    { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("SOL ticker HTTP " + response.status);
  const ticker = await response.json() as { price?: string; time?: string };
  const age = Date.now() - Date.parse(ticker.time ?? "");
  const price = positive(Number(ticker.price));
  if (!price || !Number.isFinite(age) || age < -15000 || age > 120000) throw new Error("SOL price unavailable");
  return price;
}
