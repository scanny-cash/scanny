import { recordOperationSignal } from "./operationsHealth";

export interface LiveTokenAnalytics {
  mint: string;
  symbol: string;
  name: string;
  pairAddress: string | null;
  dexId: string | null;
  priceUsd: number;
  marketCapUsd: number;
  fdvUsd: number | null;
  liquidityUsd: number;
  volume5mUsd: number;
  volume1hUsd: number;
  volume6hUsd: number;
  volume24hUsd: number;
  priceChange5m: number;
  priceChange1h: number;
  priceChange6h: number;
  priceChange24h: number;
  buys5m: number | null;
  sells5m: number | null;
  buys24h: number;
  sells24h: number;
  top10HolderPct: number | null;
  solanaTrackerMetrics: SolanaTrackerMetrics | null;
  analyticsWarning: string | null;
  riskScore: number | null;
  riskLevel: "low" | "medium" | "high" | "critical";
  riskFlags: string[];
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
  lpBurnedPct: number | null;
  isPumpFun: boolean;
  pairCreatedAt: string | null;
  oldestPairCreatedAt?: string | null;
  tokenCreatedAt?: string | null;
  bondingCurvePool?: {
    poolId: string;
    createdAt: string | null;
    migratedAt: string | null;
  } | null;
  imageUrl: string | null;
  fallbackImageUrl?: string | null;
  links: {
    dexscreener: string;
    birdeye: string;
    solscan: string;
    rugcheck: string;
    pumpfun: string;
    photon: string;
    website?: string;
    twitter?: string;
    telegram?: string;
  };
  dataSources: string[];
  fetchedAt: string;
}

export interface SolanaTrackerMetrics {
  pumpCurvePct: number | null;
  holderCount: number | null;
  topHolderPercentages: number[];
  averageTopHolderAgeWeeks: number | null;
  snipers: { count: number | null; percentage: number | null };
  bundlers: {
    count: number | null;
    percentage: number | null;
    initialPercentage: number | null;
  };
  insiders: { count: number | null; percentage: number | null };
  freshWallets: {
    count: number | null;
    percentage: number | null;
    initialPercentage: number | null;
  };
  devPercentage: number | null;
}

export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface ScannerEmbedPayload {
  title: string;
  url: string;
  description: string;
  color: number;
  thumbnailUrl?: string;
  fields: DiscordEmbedField[];
  footerText: string;
  footerIconUrl?: string;
  timestamp: string;
}

const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_EXTRACT_REGEX = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;

export function isValidSolanaAddress(address: string): boolean {
  return BASE58_REGEX.test(address.trim());
}

export function extractSolanaAddresses(text: string): string[] {
  const matches = text.match(BASE58_EXTRACT_REGEX) ?? [];
  return Array.from(new Set(matches.filter(isValidSolanaAddress)));
}

export function formatCompactUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "N/A";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(2)}K`;
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
  if (abs >= 0.0001) return `${sign}$${abs.toFixed(6)}`;
  return `${sign}$${abs.toExponential(3)}`;
}

export function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "0.0%";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

export function formatAge(isoDate: string | null): string {
  if (!isoDate) return "Unknown";
  const diffMs = Math.max(0, Date.now() - new Date(isoDate).getTime());
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = 5500,
  signalId?: "dexScreener" | "rugCheck",
  fetchImpl: typeof fetch = fetch,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "SolanaMemecoinScanner/1.0",
        ...(options.headers ?? {}),
      },
    });
    if (!res.ok) {
      if (signalId) recordOperationSignal(signalId, false, "Provider request failed.");
      return null;
    }
    const data = (await res.json()) as T;
    if (signalId) recordOperationSignal(signalId, true);
    return data;
  } catch {
    if (signalId) recordOperationSignal(signalId, false, "Provider request failed.");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface DexScreenerPair {
  chainId: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  priceUsd?: string;
  txns?: {
    m5?: { buys?: number; sells?: number };
    h24?: { buys?: number; sells?: number };
  };
  volume?: { m5?: number; h1?: number; h6?: number; h24?: number };
  priceChange?: { m5?: number; h1?: number; h6?: number; h24?: number };
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  info?: {
    imageUrl?: string;
    websites?: Array<{ url?: string }>;
    socials?: Array<{ type?: string; url?: string }>;
  };
}

interface RugCheckSummary {
  score?: number;
  score_normalised?: number;
  risks?: Array<{ name?: string; description?: string; level?: string }>;
  tokenMeta?: { mutable?: boolean };
  lpLockedPct?: number;
}

interface SolanaTrackerRiskGroup {
  count?: number;
  totalPercentage?: number;
  totalInitialPercentage?: number;
}

interface SolanaTrackerTokenResponse {
  token?: {
    image?: string | null;
    uri?: string | null;
    creation?: {
      created_time?: number;
    };
  };
  holders?: number;
  risk?: {
    top10?: number;
    snipers?: SolanaTrackerRiskGroup;
    bundlers?: SolanaTrackerRiskGroup;
    insiders?: SolanaTrackerRiskGroup;
    fresh?: SolanaTrackerRiskGroup;
    dev?: { percentage?: number };
  };
  pools?: Array<{
    poolId?: string;
    market?: string;
    curvePercentage?: number;
    createdAt?: number;
  }>;
}

interface SolanaTrackerHoldersResponse {
  total?: number;
  accounts?: Array<{
    percentage?: number;
    age?: { unix?: number };
  }>;
}

interface ProviderFetchResult<T> {
  data: T | null;
  error: string | null;
}

interface SolanaTrackerScanResult {
  token: ProviderFetchResult<SolanaTrackerTokenResponse>;
  holders: ProviderFetchResult<SolanaTrackerHoldersResponse>;
}

const SOLANA_TRACKER_CACHE_TTL_MS = 60_000;
const SOLANA_TRACKER_CACHE_MAX_ENTRIES = 500;
const solanaTrackerCache = new Map<
  string,
  { expiresAt: number; result: Promise<SolanaTrackerScanResult> }
>();

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function fetchSolanaTrackerJson<T>(
  url: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderFetchResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "SolanaMemecoinScanner/1.0",
        "x-api-key": apiKey,
      },
    });
    if (!response.ok) {
      recordOperationSignal("solanaTracker", false, "Provider request failed.");
      return { data: null, error: `HTTP ${response.status}` };
    }
    try {
      const data = (await response.json()) as T;
      recordOperationSignal("solanaTracker", true);
      return { data, error: null };
    } catch {
      recordOperationSignal("solanaTracker", false, "Provider returned invalid data.");
      return { data: null, error: "invalid JSON response" };
    }
  } catch (error) {
    recordOperationSignal("solanaTracker", false, "Provider request failed.");
    return {
      data: null,
      error:
        error instanceof Error && error.name === "AbortError"
          ? "request timed out"
          : "network error",
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildSolanaTrackerMetrics(
  tokenData: SolanaTrackerTokenResponse | null,
  holderData: SolanaTrackerHoldersResponse | null,
): SolanaTrackerMetrics | null {
  if (!tokenData && !holderData) return null;

  const holders = holderData?.accounts ?? [];
  const holderPercentages = holders
    .map((holder) => finiteNumber(holder.percentage))
    .filter((percentage): percentage is number => percentage !== null);
  const holderAgeWeeks = holders
    .map((holder) => finiteNumber(holder.age?.unix))
    .filter((unix): unix is number => unix !== null)
    .map((unix) => {
      const fundedAtMs = unix < 1_000_000_000_000 ? unix * 1000 : unix;
      return Math.max(0, (Date.now() - fundedAtMs) / (7 * 24 * 60 * 60 * 1000));
    });
  const averageTopHolderAgeWeeks =
    holderAgeWeeks.length > 0
      ? holderAgeWeeks.reduce((total, weeks) => total + weeks, 0) /
        holderAgeWeeks.length
      : null;
  const pools = tokenData?.pools ?? [];
  const pumpPool =
    pools.find((pool) => pool.market?.toLowerCase().includes("pump")) ?? null;
  const risk = tokenData?.risk;

  return {
    pumpCurvePct: finiteNumber(pumpPool?.curvePercentage),
    holderCount:
      finiteNumber(tokenData?.holders) ?? finiteNumber(holderData?.total),
    topHolderPercentages: holderPercentages.slice(0, 5),
    averageTopHolderAgeWeeks,
    snipers: {
      count: finiteNumber(risk?.snipers?.count),
      percentage: finiteNumber(risk?.snipers?.totalPercentage),
    },
    bundlers: {
      count: finiteNumber(risk?.bundlers?.count),
      percentage: finiteNumber(risk?.bundlers?.totalPercentage),
      initialPercentage: finiteNumber(risk?.bundlers?.totalInitialPercentage),
    },
    insiders: {
      count: finiteNumber(risk?.insiders?.count),
      percentage: finiteNumber(risk?.insiders?.totalPercentage),
    },
    freshWallets: {
      count: finiteNumber(risk?.fresh?.count),
      percentage: finiteNumber(risk?.fresh?.totalPercentage),
      initialPercentage: finiteNumber(risk?.fresh?.totalInitialPercentage),
    },
    devPercentage: finiteNumber(risk?.dev?.percentage),
  };
}

function fetchSolanaTrackerScanData(
  mint: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SolanaTrackerScanResult> {
  const useSharedCache = fetchImpl === fetch;
  const cached = useSharedCache ? solanaTrackerCache.get(mint) : undefined;
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  const baseUrl = `https://data.solanatracker.io/tokens/${encodeURIComponent(mint)}`;
  const result = Promise.all([
    fetchSolanaTrackerJson<SolanaTrackerTokenResponse>(baseUrl, apiKey, fetchImpl),
    fetchSolanaTrackerJson<SolanaTrackerHoldersResponse>(
      `${baseUrl}/holders?enrich=age`,
      apiKey,
      fetchImpl,
    ),
  ]).then(([token, holders]) => ({ token, holders }));

  if (useSharedCache) {
    solanaTrackerCache.set(mint, {
      expiresAt: Date.now() + SOLANA_TRACKER_CACHE_TTL_MS,
      result,
    });
  }
  if (useSharedCache && solanaTrackerCache.size > SOLANA_TRACKER_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [cachedMint, entry] of solanaTrackerCache) {
      if (entry.expiresAt <= now) solanaTrackerCache.delete(cachedMint);
    }
    while (solanaTrackerCache.size > SOLANA_TRACKER_CACHE_MAX_ENTRIES) {
      const oldestMint = solanaTrackerCache.keys().next().value;
      if (oldestMint === undefined) break;
      solanaTrackerCache.delete(oldestMint);
    }
  }
  return result;
}

async function fetchTop10HolderPctFromRpc(
  mint: string,
  rpcUrl: string,
  fetchImpl: typeof fetch,
): Promise<number | null> {
  const [supplyRes, largestRes] = await Promise.all([
    fetchJsonWithTimeout<{ result?: { value?: { uiAmount?: number } } }>(
      rpcUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTokenSupply",
          params: [mint],
        }),
      },
      4000,
      undefined,
      fetchImpl,
    ),
    fetchJsonWithTimeout<{
      result?: { value?: Array<{ uiAmount?: number | null }> };
    }>(
      rpcUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "getTokenLargestAccounts",
          params: [mint],
        }),
      },
      4000,
      undefined,
      fetchImpl,
    ),
  ]);

  const totalSupply = supplyRes?.result?.value?.uiAmount;
  const accounts = largestRes?.result?.value;
  if (!totalSupply || totalSupply <= 0 || !accounts || accounts.length === 0) {
    return null;
  }
  const top10Sum = accounts
    .slice(0, 10)
    .reduce((acc, item) => acc + (item.uiAmount ?? 0), 0);
  return Math.min(100, Number(((top10Sum / totalSupply) * 100).toFixed(2)));
}

function deriveRiskLevel(
  score: number | null,
  flags: string[],
  liquidityUsd: number,
): "low" | "medium" | "high" | "critical" {
  const lowerFlags = flags.map((f) => f.toLowerCase());
  if (
    (score !== null && score >= 75) ||
    lowerFlags.some((f) => f.includes("honeypot") || f.includes("mint authority"))
  ) {
    return "critical";
  }
  if (
    (score !== null && score >= 45) ||
    liquidityUsd < 10_000 ||
    flags.length >= 3
  ) {
    return "high";
  }
  if ((score !== null && score >= 20) || liquidityUsd < 50_000 || flags.length >= 1) {
    return "medium";
  }
  return "low";
}

export interface LiveScanOptions {
  rpcUrl?: string;
  solanaTrackerApiKey?: string;
  fetchImpl?: typeof fetch;
}

export async function scanSolanaTokenLive(
  rawMint: string,
  options: LiveScanOptions = {},
): Promise<LiveTokenAnalytics> {
  const mint = rawMint.trim();
  if (!isValidSolanaAddress(mint)) {
    throw new Error(`Invalid Solana mint address: ${mint}`);
  }

  const dataSources: string[] = [];
  const fetchImpl = options.fetchImpl ?? fetch;
  const solanaTrackerKey =
    options.solanaTrackerApiKey === undefined
      ? (process.env["SOLANA_TRACKER_API_KEY"]?.trim() ?? "")
      : options.solanaTrackerApiKey.trim();
  const rpcUrl =
    options.rpcUrl?.trim() ||
    process.env["SOLANA_RPC_URL"] ||
    "https://api.mainnet-beta.solana.com";
  const trackerRequests = solanaTrackerKey
    ? fetchSolanaTrackerScanData(mint, solanaTrackerKey, fetchImpl)
    : (recordOperationSignal(
        "solanaTracker",
        false,
        "Solana Tracker credentials are not configured.",
      ),
      Promise.resolve<SolanaTrackerScanResult>({
        token: { data: null, error: "API key not configured" },
        holders: { data: null, error: "API key not configured" },
      }));

  const [
    dexData,
    rugData,
    top10RpcPct,
    trackerResult,
  ] = await Promise.all([
    fetchJsonWithTimeout<{ pairs?: DexScreenerPair[] }>(
      `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(mint)}`,
      {},
      6000,
      "dexScreener",
      fetchImpl,
    ),
    fetchJsonWithTimeout<RugCheckSummary>(
      `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(mint)}/report/summary`,
      {},
      4500,
      "rugCheck",
      fetchImpl,
    ),
    fetchTop10HolderPctFromRpc(mint, rpcUrl, fetchImpl),
    trackerRequests,
  ]);

  const solanaPairs = (dexData?.pairs ?? []).filter(
    (p) => p.chainId === "solana",
  );
  if (solanaPairs.length === 0) {
    throw new Error(
      `No active Solana liquidity pairs found on DexScreener for mint ${mint}.`,
    );
  }
  dataSources.push("dexscreener");

  // Pick highest liquidity Solana pair
  solanaPairs.sort(
    (a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0),
  );
  const topPair = solanaPairs[0]!;
  const oldestPairCreatedAtMs = solanaPairs.reduce(
    (earliest, pair) =>
      Number.isFinite(pair.pairCreatedAt) && (pair.pairCreatedAt ?? 0) > 0
        ? Math.min(earliest, pair.pairCreatedAt!)
        : earliest,
    Number.POSITIVE_INFINITY,
  );

  const priceUsd = Number(topPair.priceUsd ?? 0);
  const marketCapUsd = Number(topPair.marketCap ?? topPair.fdv ?? 0);
  const fdvUsd = topPair.fdv ?? null;
  const liquidityUsd = Number(topPair.liquidity?.usd ?? 0);

  const riskFlags: string[] = [];
  let riskScore: number | null = null;
  let mintAuthorityRevoked: boolean | null = true;
  let freezeAuthorityRevoked: boolean | null = true;
  let lpBurnedPct: number | null = null;
  const trackerTokenData = trackerResult.token.data;
  const trackerHoldersData = trackerResult.holders.data;
  const tokenCreatedAtSec = finiteNumber(
    trackerTokenData?.token?.creation?.created_time,
  );
  const trackerPools = trackerTokenData?.pools ?? [];
  const curvePoolEntry = trackerPools.find((pool) => {
    const market = pool.market?.toLowerCase() ?? "";
    return (
      Boolean(pool.poolId) &&
      (market === "pumpfun" ||
        market === "meteora-curve" ||
        market === "boop" ||
        market === "launchpad")
    );
  });
  const migratedPoolCreatedAtMs = trackerPools.reduce((earliest, pool) => {
    const market = pool.market?.toLowerCase() ?? "";
    const isCurve =
      market === "pumpfun" ||
      market === "meteora-curve" ||
      market === "boop" ||
      market === "launchpad";
    const createdAt = finiteNumber(pool.createdAt);
    if (!isCurve && createdAt !== null && createdAt > 0) {
      return Math.min(earliest, createdAt);
    }
    return earliest;
  }, Number.POSITIVE_INFINITY);
  const curvePoolCreatedAtMs = finiteNumber(curvePoolEntry?.createdAt);
  const bondingCurvePool =
    curvePoolEntry?.poolId && Number.isFinite(migratedPoolCreatedAtMs)
      ? {
          poolId: curvePoolEntry.poolId,
          createdAt:
            curvePoolCreatedAtMs !== null && curvePoolCreatedAtMs > 0
              ? new Date(curvePoolCreatedAtMs).toISOString()
              : tokenCreatedAtSec !== null && tokenCreatedAtSec > 0
                ? new Date(tokenCreatedAtSec * 1000).toISOString()
                : null,
          migratedAt: new Date(migratedPoolCreatedAtMs).toISOString(),
        }
      : null;
  const solanaTrackerMetrics = buildSolanaTrackerMetrics(
    trackerTokenData,
    trackerHoldersData,
  );

  if (rugData) {
    dataSources.push("rugcheck");
    if (typeof rugData.score_normalised === "number") {
      riskScore = Math.round(rugData.score_normalised);
    } else if (typeof rugData.score === "number") {
      riskScore = Math.min(100, Math.round(rugData.score / 50));
    }
    if (typeof rugData.lpLockedPct === "number") {
      lpBurnedPct = Number(rugData.lpLockedPct.toFixed(1));
    }
    for (const r of rugData.risks ?? []) {
      const label = r.name || r.description;
      if (!label) continue;
      riskFlags.push(label);
      const lower = label.toLowerCase();
      if (lower.includes("mint authority")) mintAuthorityRevoked = false;
      if (lower.includes("freeze authority")) freezeAuthorityRevoked = false;
    }
  }

  if (top10RpcPct !== null) {
    dataSources.push("solana-rpc");
  }

  if (trackerTokenData || trackerHoldersData) {
    dataSources.push("solana-tracker");
  }
  const trackerTop10Pct = finiteNumber(trackerTokenData?.risk?.top10);
  const top10HolderPct = trackerTop10Pct ?? top10RpcPct;
  if (
    top10HolderPct !== null &&
    top10HolderPct > 35 &&
    !riskFlags.some((f) => f.toLowerCase().includes("holder"))
  ) {
    riskFlags.push(`Top 10 holders own ${top10HolderPct}%`);
  }

  if (liquidityUsd < 15_000) {
    riskFlags.push(`Low liquidity (${formatCompactUsd(liquidityUsd)})`);
  }

  const analyticsWarnings: string[] = [];
  if (!solanaTrackerKey) {
    analyticsWarnings.push("API key is not configured");
  } else {
    if (!trackerTokenData) {
      analyticsWarnings.push(
        `token metrics unavailable (${trackerResult.token.error ?? "no data"})`,
      );
    }
    if (!trackerHoldersData) {
      analyticsWarnings.push(
        `holder-age metrics unavailable (${trackerResult.holders.error ?? "no data"})`,
      );
    }
  }

  const isPumpFun =
    mint.toLowerCase().endsWith("pump") ||
    (topPair.dexId?.toLowerCase().includes("pump") ?? false) ||
    (trackerTokenData?.pools?.some((pool) =>
      pool.market?.toLowerCase().includes("pump"),
    ) ??
      false);

  const socials = topPair.info?.socials ?? [];
  const twitter = socials.find((s) => s.type === "twitter")?.url;
  const telegram = socials.find((s) => s.type === "telegram")?.url;
  const website = topPair.info?.websites?.[0]?.url;

  const riskLevel = deriveRiskLevel(riskScore, riskFlags, liquidityUsd);

  return {
    mint,
    symbol: topPair.baseToken?.symbol || "UNKNOWN",
    name: topPair.baseToken?.name || "Unknown Token",
    pairAddress: topPair.pairAddress ?? null,
    dexId: topPair.dexId ?? null,
    priceUsd,
    marketCapUsd,
    fdvUsd,
    liquidityUsd,
    volume5mUsd: Number(topPair.volume?.m5 ?? 0),
    volume1hUsd: Number(topPair.volume?.h1 ?? 0),
    volume6hUsd: Number(topPair.volume?.h6 ?? 0),
    volume24hUsd: Number(topPair.volume?.h24 ?? 0),
    priceChange5m: Number(topPair.priceChange?.m5 ?? 0),
    priceChange1h: Number(topPair.priceChange?.h1 ?? 0),
    priceChange6h: Number(topPair.priceChange?.h6 ?? 0),
    priceChange24h: Number(topPair.priceChange?.h24 ?? 0),
    buys5m: topPair.txns?.m5?.buys ?? null,
    sells5m: topPair.txns?.m5?.sells ?? null,
    buys24h: Number(topPair.txns?.h24?.buys ?? 0),
    sells24h: Number(topPair.txns?.h24?.sells ?? 0),
    top10HolderPct,
    solanaTrackerMetrics,
    analyticsWarning:
      analyticsWarnings.length > 0
        ? `⚠️ Solana Tracker ${analyticsWarnings.join("; ")}.`
        : null,
    riskScore,
    riskLevel,
    riskFlags: Array.from(new Set(riskFlags)),
    mintAuthorityRevoked,
    freezeAuthorityRevoked,
    lpBurnedPct,
    isPumpFun,
    pairCreatedAt: topPair.pairCreatedAt
      ? new Date(topPair.pairCreatedAt).toISOString()
      : null,
    oldestPairCreatedAt: Number.isFinite(oldestPairCreatedAtMs)
      ? new Date(oldestPairCreatedAtMs).toISOString()
      : null,
    tokenCreatedAt:
      tokenCreatedAtSec !== null && tokenCreatedAtSec > 0
        ? new Date(tokenCreatedAtSec * 1000).toISOString()
        : null,
    bondingCurvePool,
    imageUrl:
      trackerTokenData?.token?.image?.trim() ||
      topPair.info?.imageUrl?.trim() ||
      null,
    fallbackImageUrl: topPair.info?.imageUrl?.trim() || null,
    links: {
      dexscreener:
        topPair.url || `https://dexscreener.com/solana/${encodeURIComponent(mint)}`,
      birdeye: `https://birdeye.so/token/${encodeURIComponent(mint)}?chain=solana`,
      solscan: `https://solscan.io/token/${encodeURIComponent(mint)}`,
      rugcheck: `https://rugcheck.xyz/tokens/${encodeURIComponent(mint)}`,
      pumpfun: `https://pump.fun/coin/${encodeURIComponent(mint)}`,
      photon: `https://photon-sol.tinyastro.io/en/lp/${encodeURIComponent(mint)}`,
      ...(website ? { website } : {}),
      ...(twitter ? { twitter } : {}),
      ...(telegram ? { telegram } : {}),
    },
    dataSources,
    fetchedAt: new Date().toISOString(),
  };
}

export function buildScannerEmbed(
  scan: LiveTokenAnalytics,
  callContext?: {
    firstCallPerformance?: {
      username: string;
      avatarUrl?: string | null;
      entryMarketCapUsd: number;
      callAge: string;
      currentMultiplier: number;
      peakMultiplier: number;
    };
  },
  initialScan?: {
    fdvUsd: number | null;
    scannedAt: Date | string;
  },
): ScannerEmbedPayload {
  const currentFdv = scan.fdvUsd;
  const initialFdv = initialScan?.fdvUsd ?? null;
  const comparisonAge = initialScan
    ? formatElapsed(Date.now() - new Date(initialScan.scannedAt).getTime())
    : null;
  const fdvLine =
    initialFdv !== null &&
    initialFdv !== undefined &&
    comparisonAge !== null
      ? `💎 FDV: **${formatScanUsd(initialFdv)} ➡️ ${formatScanUsd(currentFdv)}** [${comparisonAge}]`
      : `💎 FDV: **${formatScanUsd(currentFdv)}**`;

  const analytics = scan.solanaTrackerMetrics;
  const pumpProgressLine =
    scan.isPumpFun &&
    analytics !== null &&
    analytics.pumpCurvePct !== null
      ? `⏳ **${analytics.pumpCurvePct.toFixed(0)}%** @ Pump`
      : null;
  const top10Pct =
    scan.top10HolderPct ??
    (analytics?.topHolderPercentages.length
      ? Number(
          analytics.topHolderPercentages
            .slice(0, 5)
            .reduce((total, percentage) => total + percentage, 0)
            .toFixed(1),
        )
      : null);
  const topHolderValues =
    analytics?.topHolderPercentages
      .map((percentage) => `**${percentage.toFixed(1)}**`)
      .join(" · ") ?? "";
  const topHolderLine =
    topHolderValues || top10Pct !== null
      ? `👥 TH: ${topHolderValues}${top10Pct !== null ? ` [**${top10Pct.toFixed(1)}%**]` : ""}`
      : null;
  const holderCount = analytics?.holderCount ?? null;
  const averageHolderAgeWeeks = analytics?.averageTopHolderAgeWeeks ?? null;
  const holderAgeLine =
    holderCount !== null || averageHolderAgeWeeks !== null
       ? `🤝 Total: **${holderCount !== null ? formatScanCount(holderCount) : "N/A"}**${averageHolderAgeWeeks !== null ? ` · avg **${Math.round(averageHolderAgeWeeks)}w** top-wallet age` : ""}`
      : null;
  const bundlers = analytics?.bundlers;
  const bundleLine =
    bundlers &&
    (bundlers.count !== null ||
      bundlers.percentage !== null ||
      bundlers.initialPercentage !== null)
      ? `📦 Bundlers: ${bundlers.count ?? "N/A"} · ${bundlers.percentage !== null ? `**${formatMetricPct(bundlers.percentage)}%**` : "N/A"}${bundlers.initialPercentage !== null ? ` (initial **${formatMetricPct(bundlers.initialPercentage)}%**)` : ""}`
      : null;
  const snipers = analytics?.snipers;
  const sniperLine =
    snipers && (snipers.count !== null || snipers.percentage !== null)
      ? `🎯 Snipers: ${snipers.count ?? "N/A"} · ${snipers.percentage !== null ? `**${formatMetricPct(snipers.percentage)}%**` : "N/A"}`
      : null;
  const freshWallets = analytics?.freshWallets;
  const freshLine =
    freshWallets &&
    (freshWallets.count !== null ||
      freshWallets.percentage !== null ||
      freshWallets.initialPercentage !== null)
      ? `🌱 Fresh: ${freshWallets.count ?? "N/A"} · ${freshWallets.percentage !== null ? `**${formatMetricPct(freshWallets.percentage)}%**` : "N/A"}${freshWallets.initialPercentage !== null ? ` · initial **${formatMetricPct(freshWallets.initialPercentage)}%**` : ""}`
      : null;
  const insiders = analytics?.insiders;
  const insiderLine =
    insiders && (insiders.count !== null || insiders.percentage !== null)
      ? `🧬 Insiders: ${insiders.count ?? "N/A"} · ${insiders.percentage !== null ? `**${formatMetricPct(insiders.percentage)}%**` : "N/A"}`
      : null;
  const devLine =
    analytics?.devPercentage !== null &&
    analytics?.devPercentage !== undefined
      ? `🧑‍💻 DEV: **${formatMetricPct(analytics.devPercentage)}%**`
      : null;

  const marketLines = [
    pumpProgressLine,
    fdvLine,
    `📊 Vol: **${formatScanUsd(scan.volume24hUsd)}** · Age: **${formatAge(scan.pairCreatedAt)}**`,
    `🚀 5M: **${formatScanUsd(scan.volume5mUsd)}** · **${formatPct(scan.priceChange5m)}**${scan.buys5m !== null && scan.sells5m !== null ? ` · **B ${scan.buys5m} / S ${scan.sells5m}**` : ""}`,
  ].filter((line): line is string => Boolean(line));
  const holderLines = [topHolderLine, holderAgeLine].filter(
    (line): line is string => Boolean(line),
  );
  const walletRiskLines = [
    bundleLine,
    sniperLine,
    freshLine,
    insiderLine,
    devLine,
  ].filter((line): line is string => Boolean(line));
  const firstCall = callContext?.firstCallPerformance;
  const callFooterText = firstCall
    ? `🏆 @${firstCall.username} called at ${formatScanUsd(firstCall.entryMarketCapUsd)} · ${firstCall.callAge} · Current ${firstCall.currentMultiplier.toFixed(2)}x · Peak ${firstCall.peakMultiplier.toFixed(2)}x`
    : "";
  const chartLinks = [
    `[DEX](${scan.links.dexscreener})`,
    `[Photon](${scan.links.photon})`,
  ];
  const moreLinks = [
    `[Birdeye](${scan.links.birdeye})`,
    `[Solscan](${scan.links.solscan})`,
    `[RugCheck](${scan.links.rugcheck})`,
    scan.isPumpFun ? `[Pump.fun](${scan.links.pumpfun})` : null,
    scan.links.website ? `[Web](${scan.links.website})` : null,
    scan.links.twitter ? `[X](${scan.links.twitter})` : null,
    scan.links.telegram ? `[Telegram](${scan.links.telegram})` : null,
  ].filter(Boolean);

  const linkLines = [`📈 Chart: ${chartLinks.join(" · ")}`];
  if (moreLinks.length > 0) {
    linkLines.push(`🧰 More: ${moreLinks.join(" · ")}`);
  }
  const descriptionGroups = [
    marketLines.join("\n"),
    holderLines.join("\n"),
    walletRiskLines.join("\n"),
    linkLines.join("\n"),
    scan.analyticsWarning,
    `\`\`\`${scan.mint}\`\`\``,
  ].filter((group): group is string => Boolean(group));

  return {
    title: "",
    url: "",
    description: descriptionGroups.join("\n\n"),
    color: 0x4d86c6,
    fields: [],
    footerText: callFooterText,
    ...(firstCall?.avatarUrl ? { footerIconUrl: firstCall.avatarUrl } : {}),
    timestamp: "",
  };
}

function formatScanUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "N/A";
  }
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
  if (abs >= 0.0001) return `${sign}$${abs.toFixed(6)}`;
  return `${sign}$${abs.toExponential(2)}`;
}

function formatScanCount(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}

function formatMetricPct(value: number): string {
  const abs = Math.abs(value);
  const decimals = abs >= 1 ? 1 : abs >= 0.1 ? 2 : 3;
  return String(Number(value.toFixed(decimals)));
}

function formatElapsed(durationMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
  if (totalMinutes < 1) return "<1m";
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
