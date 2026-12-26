import { quoteCooldown } from "./quoteCooldown";
import { fetchMarkets, geckoCooldown, type Market, tokenLinks } from "./geckoMarket";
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

const jupiterCooldown = quoteCooldown("Jupiter");

// Share parsed results only while a batch is pending. Keep provider choice,
// fallback and per-caller result collection independent. No price cache.
function sharePending<T>() {
  const pending = new WeakMap<typeof fetch, Map<string, Promise<T>>>();
  return (fetcher: typeof fetch, key: string, start: () => Promise<T>): Promise<T> => {
    let work = pending.get(fetcher);
    if (!work) {
      work = new Map();
      pending.set(fetcher, work);
    }
    const existing = work.get(key);
    if (existing) return existing;
    // Register first, even when the transport synchronously starts another scan.
    const request = Promise.resolve().then(start).finally(() => work.delete(key));
    work.set(key, request);
    return request;
  };
}
const shareJupiter = sharePending<Quote[]>();
const shareGecko = sharePending<Quote[]>();
const shareLinks = sharePending<Awaited<ReturnType<typeof tokenLinks>>>();

// Coalesce waiting mints before reserving a rate-limit slot.
type RequestGroup = { mints: string[]; resolve: (quotes: Quote[]) => void; reject: (err: unknown) => void };
export function jupiterQueue(fetcher: typeof fetch) {
  const waiting: RequestGroup[] = [];
  let timer: NodeJS.Timeout | undefined;
  let nextStart = 0;
  function schedule() {
    if (timer || !waiting.length) return;
    const delay = Math.max(40, nextStart - Date.now(), jupiterCooldown.remaining(fetcher));
    timer = setTimeout(() => {
      timer = undefined;
      // A 429 may have arrived while this batch was already waiting.
      if (jupiterCooldown.remaining(fetcher)) return schedule();
      const group: RequestGroup[] = [];
      let ids = new Set<string>();
      while (waiting.length) {
        const merged = new Set([...ids, ...waiting[0]!.mints]);
        if (merged.size > 30) break;
        ids = merged;
        group.push(waiting.shift()!);
      }
      nextStart = Date.now() + 2100;
      void requestJupiter([...ids], fetcher).then(
        items => group.forEach(req => req.resolve(items.filter(item => req.mints.includes(item.mint)))),
        err => group.forEach(req => req.reject(err)),
      );
      schedule();
    }, Math.min(delay, 2_147_483_647));
  }
  return (mints: string[]) => new Promise<Quote[]>((resolve, reject) => {
    if (mints.length > 30 || waiting.length >= 120) return reject(new Error("Market quote batch too large"));
    waiting.push({ mints, resolve, reject });
    schedule();
  });
}
const queues = new WeakMap<typeof fetch, ReturnType<typeof jupiterQueue>>();
async function jupiterBatch(batch: string[], fetcher: typeof fetch) {
  // New callers can fall back immediately. Previously queued work stays paced.
  if (jupiterCooldown.remaining(fetcher)) throw new Error("Jupiter cooling down");
  return shareJupiter(fetcher, [...batch].sort().join(","), () => {
    if (fetcher !== fetch) return requestJupiter(batch, fetcher);
    let queue = queues.get(fetcher);
    if (!queue) {
      queue = jupiterQueue(fetcher);
      queues.set(fetcher, queue);
    }
    return queue(batch);
  });
}
async function requestJupiter(batch: string[], fetcher: typeof fetch) {
  const response = await jupiterCooldown.request(fetcher, "https://api.jup.ag/tokens/v2/search?query=" + batch.join(","),
    { redirect: "error", signal: AbortSignal.timeout(4500) });
  if (!response.ok) throw new Error("Jupiter market HTTP " + response.status);
  const tokens = await response.json() as JupiterToken[];
  if (!Array.isArray(tokens)) throw new Error("Invalid Jupiter markets");
  return tokens.filter(t => t && batch.includes(t.id) && positive(t.usdPrice) && positive(t.liquidity)).map(jupiterMarket);
}

async function geckoBatch(batch: string[], fetcher: typeof fetch): Promise<Quote[]> {
  if (geckoCooldown.remaining(fetcher)) throw new Error("GeckoTerminal cooling down");
  return shareGecko(fetcher, [...batch].sort().join(","), async () => {
    try {
      const results = await fetchMarkets(batch, fetcher);
      recordOperationSignal("geckoTerminal", true);
      return Array.from(results.values(), m => ({ ...m, source: "geckoterminal" as const }));
    } catch (error) {
      recordOperationSignal("geckoTerminal", false, "Provider request failed.");
      throw error;
    }
  });
}

export function scanLinks(mint: string, fetcher: typeof fetch) {
  if (geckoCooldown.remaining(fetcher)) return;
  return shareLinks(fetcher, mint, () => tokenLinks(mint, fetcher));
}

// Interactive scans prefer pool-specific data. Background refreshes are batched
// separately so a busy 24-hour watchlist cannot exhaust the scanner's quota.
export async function quotesFor(
  mints: string[], fetcher = fetch, purpose: "monitor" | "scan" | "outcomes" = "monitor",
) {
  const unique = [...new Set(mints.filter(m => address.test(m)))];
  const quotes = new Map<string, Quote & { receivedAt: Date }>();
  const missing: string[] = [];
  function collect(items: Quote[]) {
    const receivedAt = new Date();
    for (const item of items) {
      if (positive(item.priceUsd) && positive(item.liquidityUsd) && !quotes.has(item.mint)) {
        quotes.set(item.mint, { ...structuredClone(item), receivedAt });
      }
    }
  }
  let failure: unknown;
  for (let i = 0; i < unique.length; i += 30) {
    const batch = unique.slice(i, i + 30);
    try {
      if (purpose === "scan") {
        collect(await geckoBatch(batch, fetcher).catch(() => jupiterBatch(batch, fetcher)));
      } else {
        try {
          collect(await jupiterBatch(batch, fetcher));
          if (purpose === "outcomes") missing.push(...batch.filter(mint => !quotes.has(mint)));
        } catch {
          collect(await geckoBatch(batch, fetcher));
        }
      }
    } catch (error) {
      failure = error;
      // Keep completed batches, especially the due checkpoints at the front.
      if (String(error).includes("cooling down") || String(error).includes("429")) break;
    }
  }
  // A successful batch may silently omit thin markets. Spend at most one
  // extra batch per tracker poll and rotate long lists through that allowance.
  if (missing.length) {
    const offset = (Math.floor(Date.now() / 60_000) % Math.ceil(missing.length / 30)) * 30;
    try {
      collect(await geckoBatch(missing.slice(offset, offset + 30), fetcher));
    } catch (error) {
      failure = error;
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
