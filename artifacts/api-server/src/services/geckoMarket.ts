// Public, read-only feed. Never send wallet, caller or service credentials.
const network = "https://api.geckoterminal.com/api/v2/networks/solana";
const endpoint = network + "/tokens";
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
type Activity = { buys?: number; sells?: number };
type Windows = Partial<Record<"m5" | "h1" | "h6" | "h24", string | number>>;
type Token = {
  id: string;
  attributes: {
    address: string; symbol?: string; name?: string; image_url?: string;
    fdv_usd?: string; market_cap_usd?: string; price_usd?: string;
    launchpad_details?: { completed?: boolean; migrated_destination_pool_address?: string };
  };
  relationships?: { top_pools?: { data?: { id: string }[] } };
};
type Pool = {
  id: string;
  attributes: {
    address: string; base_token_price_usd?: string; quote_token_price_usd?: string;
    fdv_usd?: string; market_cap_usd?: string;
    reserve_in_usd?: string; pool_created_at?: string; volume_usd?: Windows;
    price_change_percentage?: Windows; transactions?: { m5?: Activity; h24?: Activity };
  };
  relationships?: {
    base_token?: { data?: { id: string } }; quote_token?: { data?: { id: string } };
    dex?: { data?: { id: string } };
  };
};
function numeric(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}
function positive(value: unknown) {
  const n = numeric(value);
  return n !== undefined && n > 0 ? n : undefined;
}
function windows(data?: Windows) {
  return { m5: numeric(data?.m5), h1: numeric(data?.h1), h6: numeric(data?.h6), h24: numeric(data?.h24) };
}
function counts(activity?: Activity, isBase = true) {
  return { buys: numeric(isBase ? activity?.buys : activity?.sells), sells: numeric(isBase ? activity?.sells : activity?.buys) };
}
function tokenImage(value: unknown) {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password &&
        ["assets.geckoterminal.com", "coin-images.coingecko.com"].includes(url.hostname)) return url.href;
  } catch { /* Optional artwork. */ }
  return undefined;
}

function readMarket(token: Token, pool: Pool) {
  const attrs = token.attributes;
  const p = pool.attributes;
  if (!p || !address.test(p.address) || pool.id !== "solana_" + p.address) return;
  const isBase = pool.relationships?.base_token?.data?.id === token.id;
  const isQuote = pool.relationships?.quote_token?.data?.id === token.id;
  if (isBase === isQuote) return;
  const dexId = pool.relationships?.dex?.data?.id;
  const launch = attrs.launchpad_details;
  // Indexes can lag at graduation. Never value a migrated token on a retired curve.
  if (launch?.migrated_destination_pool_address && launch.migrated_destination_pool_address !== p.address) return;
  if (launch?.completed && (!dexId || dexId === "pump-fun" || dexId === "pumpfun")) return;
  const priceUsd = positive(isBase ? p.base_token_price_usd : p.quote_token_price_usd);
  if (!priceUsd) return;
  const liquidityUsd = positive(p.reserve_in_usd);
  const created = Date.parse(p.pool_created_at ?? "");
  return {
    mint: attrs.address, name: typeof attrs.name === "string" ? attrs.name : undefined,
    symbol: typeof attrs.symbol === "string" ? attrs.symbol : undefined,
    pairAddress: p.address, dexId, isBase, priceUsd, liquidityUsd,
    tokenPriceUsd: positive(attrs.price_usd),
    marketCap: isBase ? positive(p.market_cap_usd) ?? positive(attrs.market_cap_usd) : positive(attrs.market_cap_usd),
    fdv: isBase ? positive(p.fdv_usd) ?? positive(attrs.fdv_usd) : positive(attrs.fdv_usd),
    pairCreatedAt: Number.isFinite(created) ? created : undefined,
    volume: windows(p.volume_usd), priceChange: windows(isBase ? p.price_change_percentage : undefined),
    txns: { m5: counts(p.transactions?.m5, isBase), h24: counts(p.transactions?.h24, isBase) },
    imageUrl: tokenImage(attrs.image_url),
  };
}
export type Market = NonNullable<ReturnType<typeof readMarket>>;

export function parseMarkets(body: unknown, requested: readonly string[]) {
  const { data, included } = (body ?? {}) as { data?: Token[]; included?: Pool[] };
  if (!Array.isArray(data) || (included !== undefined && !Array.isArray(included))) {
    throw new Error("Invalid GeckoTerminal response");
  }
  const pools = new Map((included ?? []).filter(p => p?.id).map(p => [p.id, p]));
  const result = new Map<string, Market>();
  for (const token of data) {
    const mint = token?.attributes?.address;
    if (!mint || !requested.includes(mint) || token.id !== "solana_" + mint) continue;
    const links = token.relationships?.top_pools?.data;
    if (!Array.isArray(links)) continue;
    for (const link of links) {
      const pool = pools.get(link?.id);
      if (!pool) continue;
      const market = readMarket(token, pool);
      const previous = result.get(mint);
      if (market && (!previous || (market.liquidityUsd ?? 0) > (previous.liquidityUsd ?? 0))) result.set(mint, market);
    }
  }
  return result;
}

export function marketUrl(mints: string[]) {
  return endpoint + "/multi/" + mints.map(encodeURIComponent).join(",") + "?include=top_pools";
}

export async function fetchMarkets(mints: string[], fetcher = fetch) {
  const unique = [...new Set(mints.filter(m => address.test(m)))];
  const results = new Map<string, Market>();
  for (let i = 0; i < unique.length; i += 30) {
    const batch = unique.slice(i, i + 30);
    const response = await fetcher(marketUrl(batch), { redirect: "error", signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error("GeckoTerminal HTTP " + response.status);
    const body = await response.json() as { data: Token[] };
    for (const [mint, market] of parseMarkets(body, batch)) results.set(mint, market);

    // The launchpad can report migration before the top-pool index switches.
    // Resolve those destinations in one request, validating the mint again.
    const pending = new Map<string, Token>();
    for (const token of body.data) {
      const mint = token?.attributes?.address;
      const dest = token?.attributes?.launchpad_details?.migrated_destination_pool_address;
      if (mint && batch.includes(mint) && token.id === "solana_" + mint && !results.get(mint)?.liquidityUsd &&
          typeof dest === "string" && address.test(dest)) pending.set(dest, token);
    }
    if (!pending.size) continue;
    try {
      const pools = await fetcher(network + "/pools/multi/" + [...pending.keys()].join(","),
        { redirect: "error", signal: AbortSignal.timeout(4000) });
      if (!pools.ok) throw new Error("GeckoTerminal destination HTTP " + pools.status);
      const payload = await pools.json() as { data: Pool[] };
      for (const pool of payload.data) {
        const token = pending.get(pool?.attributes?.address);
        if (!token) continue;
        const market = readMarket(token, pool);
        if (market?.isBase && market.liquidityUsd) results.set(market.mint, market);
      }
    } catch (error) {
      // Preserve other verified quotes. Never substitute the retired curve.
      if (batch.length === 1) throw error;
    }
  }
  return results;
}

// SOL is frequently the quote asset of an unrelated token. Use its own USD price.
export async function solUsd(wrappedSol: string, fetcher = fetch) {
  const market = (await fetchMarkets([wrappedSol], fetcher)).get(wrappedSol);
  if (!market?.tokenPriceUsd || !market.liquidityUsd) throw new Error("SOL price unavailable");
  return market.tokenPriceUsd;
}

export async function tokenLinks(mint: string, fetcher = fetch) {
  try {
    const response = await fetcher(endpoint + "/" + encodeURIComponent(mint) + "/info",
      { redirect: "error", signal: AbortSignal.timeout(2200) });
    if (!response.ok) return;
    const { data } = await response.json() as { data?: { id: string; attributes?: {
      websites?: string[]; twitter_handle?: string; telegram_handle?: string;
    } } };
    if (data?.id !== "solana_" + mint || !data.attributes) return;
    const { websites, twitter_handle, telegram_handle } = data.attributes;
    const website = Array.isArray(websites) ? websites.find(value => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password &&
          !/(^|\.)dexscreener\.com$/i.test(url.hostname);
      } catch { return false; }
    }) : undefined;
    const handle = (s?: string) => typeof s === "string" && /^[a-zA-Z0-9_]{1,32}$/.test(s) ? s : undefined;
    return { website, twitter: handle(twitter_handle) ? "https://x.com/" + twitter_handle : undefined,
      telegram: handle(telegram_handle) ? "https://t.me/" + telegram_handle : undefined };
  } catch { return; }
}
