import { recordOperationSignal } from "./operationsHealth";
import { fetchWebacyScanMetrics, type WebacyDisplayMetrics } from "./webacyMetrics";
import {
  buildCanonicalScanCard,
  renderScanCardDiscordEmbed,
  type ScanFirstCallContext,
  type ScanInitialSnapshot,
} from "./scanCardModel";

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
  deployerAddress?: string | null;
  dexScreenerPaid?: boolean | null;
  totalEffectiveFeePct?: number | null;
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

export interface SolanaTrackerMetrics extends Partial<WebacyDisplayMetrics> {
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
  sniperConfidence?: number | null;
  dexScreenerPaid?: boolean | null;
  deployerAddress?: string | null;
  devLaunched24Hours?: number | null;
  buySellTaxes?: {
    hasBuyTax: boolean | null;
    hasSellTax: boolean | null;
    hasTransferTax: boolean | null;
    buyTaxPct: number | null;
    sellTaxPct: number | null;
    transferTaxPct: number | null;
  };
  poolFees?: {
    dex: string | null;
    tradeFeePct: number | null;
    creatorFeePct: number | null;
    totalFeePct: number | null;
  };
  totalEffectiveFeePct?: number | null;
  sniperAddresses?: Array<{
    address: string | null;
    initiallyAcquiredPct: number | null;
    currentHoldingPct: number | null;
  }>;
  bundlerAddresses?: Array<{
    address: string | null;
    initiallyAcquiredPct: number | null;
    currentHoldingPct: number | null;
  }>;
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
    sniperConfidence: null,
    dexScreenerPaid: null,
    deployerAddress: null,
    devLaunched24Hours: null,
    buySellTaxes: {
      hasBuyTax: null,
      hasSellTax: null,
      hasTransferTax: null,
      buyTaxPct: null,
      sellTaxPct: null,
      transferTaxPct: null,
    },
    poolFees: {
      dex: null,
      tradeFeePct: null,
      creatorFeePct: null,
      totalFeePct: null,
    },
    totalEffectiveFeePct: null,
    sniperAddresses: [],
    bundlerAddresses: [],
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
  /** @deprecated Tracker scan path removed; use webacyApiKey. */
  solanaTrackerApiKey?: string;
  webacyApiKey?: string;
  /** Opt in only for initial bot scans, never for price or status polling. */
  includeWebacyDetails?: boolean;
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
  const webacyKey =
    options.webacyApiKey === undefined
      ? (process.env["WEBACY_API_KEY"]?.trim() ?? "")
      : options.webacyApiKey.trim();
  const rpcUrl =
    options.rpcUrl?.trim() ||
    process.env["SOLANA_RPC_URL"] ||
    "https://api.mainnet-beta.solana.com";
  const webacyRequest = webacyKey
    ? fetchWebacyScanMetrics(mint, webacyKey, fetchImpl, options.includeWebacyDetails)
    : (recordOperationSignal(
        "webacy",
        false,
        "Webacy credentials are not configured.",
      ),
      Promise.resolve({
        metrics: null,
        top10HolderPct: null,
        mintable: null,
        freezable: null,
        deployerAddress: null,
        dexScreenerPaid: null,
        totalEffectiveFeePct: null,
        error: "API key not configured",
      }));

  const [
    dexData,
    rugData,
    top10RpcPct,
    webacyResult,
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
    webacyRequest,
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
  // Missing authority evidence is unknown, never a positive safety claim.
  let mintAuthorityRevoked: boolean | null = null;
  let freezeAuthorityRevoked: boolean | null = null;
  let lpBurnedPct: number | null = null;
  const bondingCurvePool = null;
  const solanaTrackerMetrics = webacyResult.metrics;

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

  if (webacyResult.metrics) {
    dataSources.push("webacy");
  }
  if (webacyResult.mintable !== null) {
    mintAuthorityRevoked = !webacyResult.mintable;
  }
  if (webacyResult.freezable !== null) {
    freezeAuthorityRevoked = !webacyResult.freezable;
  }
  const top10HolderPct = webacyResult.top10HolderPct ?? top10RpcPct;
  if (
    top10HolderPct !== null &&
    top10HolderPct > 35 &&
    !riskFlags.some((f) => f.toLowerCase().includes("holder"))
  ) {
    riskFlags.push(`Top 10 holders own ${top10HolderPct}%`);
  }

  const buySellTaxes = webacyResult.metrics?.buySellTaxes ?? null;
  const hasBuySellTaxSignal =
    buySellTaxes !== null &&
    (buySellTaxes.hasBuyTax === true ||
      buySellTaxes.hasSellTax === true ||
      buySellTaxes.hasTransferTax === true ||
      buySellTaxes.buyTaxPct !== null ||
      buySellTaxes.sellTaxPct !== null ||
      buySellTaxes.transferTaxPct !== null);
  if (hasBuySellTaxSignal && buySellTaxes !== null) {
    const taxPct =
      buySellTaxes.buyTaxPct ??
      buySellTaxes.sellTaxPct ??
      buySellTaxes.transferTaxPct;
    riskFlags.push(
      taxPct !== null && taxPct !== undefined
        ? `Buy/sell tax ${taxPct}%`
        : "Token has buy/sell/transfer tax",
    );
  }
  if (webacyResult.dexScreenerPaid === true) {
    riskFlags.push("DexScreener paid");
  }

  if (liquidityUsd < 15_000) {
    riskFlags.push(`Low liquidity (${formatCompactUsd(liquidityUsd)})`);
  }

  const analyticsWarnings: string[] = [];
  if (!webacyKey) {
    analyticsWarnings.push("Webacy API key is not configured");
  } else if (webacyResult.error || !webacyResult.metrics) {
    analyticsWarnings.push(
      `Webacy metrics unavailable (${webacyResult.error ?? "no data"})`,
    );
  }

  const isPumpFun =
    mint.toLowerCase().endsWith("pump") ||
    (topPair.dexId?.toLowerCase().includes("pump") ?? false);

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
    deployerAddress: webacyResult.deployerAddress,
    dexScreenerPaid: webacyResult.dexScreenerPaid,
    totalEffectiveFeePct: webacyResult.totalEffectiveFeePct,
    isPumpFun,
    pairCreatedAt: topPair.pairCreatedAt
      ? new Date(topPair.pairCreatedAt).toISOString()
      : null,
    oldestPairCreatedAt: Number.isFinite(oldestPairCreatedAtMs)
      ? new Date(oldestPairCreatedAtMs).toISOString()
      : null,
    tokenCreatedAt: null,
    bondingCurvePool,
    imageUrl: topPair.info?.imageUrl?.trim() || null,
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
  callContext?: ScanFirstCallContext,
  initialScan?: ScanInitialSnapshot,
): ScannerEmbedPayload {
  return renderScanCardDiscordEmbed(
    buildCanonicalScanCard(scan, callContext, initialScan),
  );
}
