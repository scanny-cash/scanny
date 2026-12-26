import { recordOperationSignal } from "./operationsHealth";

/** Optional display-only evidence, separate from the trading-lite risk inputs. */
export interface WebacyDisplayMetrics {
  webacyRisk: number | null;
  earlyBuyers: number | null;
  earlyHoldingPct: number | null;
  /** Number of early buyers still holding, not a percentage. */
  earlyRetention: number | null;
}

export interface WebacyMappedMetrics extends Partial<WebacyDisplayMetrics> {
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
  sniperConfidence: number | null;
  dexScreenerPaid: boolean | null;
  deployerAddress: string | null;
  devLaunched24Hours: number | null;
  buySellTaxes: {
    hasBuyTax: boolean | null;
    hasSellTax: boolean | null;
    hasTransferTax: boolean | null;
    buyTaxPct: number | null;
    sellTaxPct: number | null;
    transferTaxPct: number | null;
  };
  poolFees: {
    dex: string | null;
    tradeFeePct: number | null;
    creatorFeePct: number | null;
    totalFeePct: number | null;
  };
  totalEffectiveFeePct: number | null;
  sniperAddresses: WebacyMappedWallet[];
  bundlerAddresses: WebacyMappedWallet[];
}

export interface WebacyMappedWallet {
  address: string | null;
  initiallyAcquiredPct: number | null;
  currentHoldingPct: number | null;
}

export interface WebacyBuySellTaxes {
  has_buy_tax?: boolean;
  has_sell_tax?: boolean;
  has_transfer_tax?: boolean;
  buy_tax_percentage?: number;
  sell_tax_percentage?: number;
  transfer_tax_percentage?: number;
}

export interface WebacyPoolFees {
  pool_address?: string;
  dex?: string;
  pool_type?: string;
  trade_fee_percentage?: number;
  creator_fee_percentage?: number;
  total_fee_percentage?: number;
}

export interface WebacyTradingLiteWallet {
  address?: string;
  initiallyAcquiredPercentage?: number;
  initiallyAcquiredAmount?: number;
  currentHoldingPercentage?: number;
  currentHoldingAmount?: number;
}

export interface WebacyTradingLiteResponse {
  CA?: string;
  DA?: string;
  Top10Holders?: number;
  SniperPercentageOnLaunch?: number;
  SniperPercentageHolding?: number;
  SniperAddresses?: unknown[];
  SniperConfidence?: number | null;
  BundlerPercentageOnLaunch?: number;
  BundlerPercentageHolding?: number;
  BundlerAddresses?: WebacyTradingLiteWallet[];
  TotalHolders?: number;
  DevHoldingPercentage?: number;
  DevLaunched24Hours?: number;
  DexScreenerPaid?: boolean;
  buy_sell_taxes?: WebacyBuySellTaxes;
  pool_fees?: WebacyPoolFees;
  total_effective_fee_percentage?: number;
  mintable?: boolean;
  freezable?: boolean;
  analysisTimestamp?: number;
}

export interface WebacyScanResult {
  metrics: WebacyMappedMetrics | null;
  top10HolderPct: number | null;
  mintable: boolean | null;
  freezable: boolean | null;
  deployerAddress: string | null;
  dexScreenerPaid: boolean | null;
  totalEffectiveFeePct: number | null;
  error: string | null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function mapWebacyTradingLiteToMetrics(
  data: WebacyTradingLiteResponse | null,
  details?: WebacyDisplayMetrics,
): WebacyScanResult {
  if (!data) {
    return {
      metrics: null,
      top10HolderPct: null,
      mintable: null,
      freezable: null,
      deployerAddress: null,
      dexScreenerPaid: null,
      totalEffectiveFeePct: null,
      error: "no data",
    };
  }

  const sniperAddresses = Array.isArray(data.SniperAddresses)
    ? data.SniperAddresses
    : [];
  const bundlerAddresses = Array.isArray(data.BundlerAddresses)
    ? data.BundlerAddresses
    : [];
  const top10HolderPct = finiteNumber(data.Top10Holders);
  const holderCount = finiteNumber(data.TotalHolders);
  const sniperPct = finiteNumber(data.SniperPercentageHolding);
  const bundlerPct = finiteNumber(data.BundlerPercentageHolding);
  const bundlerInitialPct = finiteNumber(data.BundlerPercentageOnLaunch);
  const sniperLaunchPct = finiteNumber(data.SniperPercentageOnLaunch);

  const deployerAddress =
    typeof data.DA === "string" && data.DA.trim() !== "" ? data.DA.trim() : null;
  const dexScreenerPaid =
    typeof data.DexScreenerPaid === "boolean" ? data.DexScreenerPaid : null;
  const totalEffectiveFeePct = finiteNumber(data.total_effective_fee_percentage);
  const sniperConfidence = finiteNumber(data.SniperConfidence);
  const devLaunched24Hours = finiteNumber(data.DevLaunched24Hours);

  const taxes = data.buy_sell_taxes;
  const buySellTaxes = {
    hasBuyTax: typeof taxes?.has_buy_tax === "boolean" ? taxes.has_buy_tax : null,
    hasSellTax:
      typeof taxes?.has_sell_tax === "boolean" ? taxes.has_sell_tax : null,
    hasTransferTax:
      typeof taxes?.has_transfer_tax === "boolean"
        ? taxes.has_transfer_tax
        : null,
    buyTaxPct: finiteNumber(taxes?.buy_tax_percentage),
    sellTaxPct: finiteNumber(taxes?.sell_tax_percentage),
    transferTaxPct: finiteNumber(taxes?.transfer_tax_percentage),
  };

  const fees = data.pool_fees;
  const poolFees = {
    dex: typeof fees?.dex === "string" && fees.dex !== "" ? fees.dex : null,
    tradeFeePct: finiteNumber(fees?.trade_fee_percentage),
    creatorFeePct: finiteNumber(fees?.creator_fee_percentage),
    totalFeePct: finiteNumber(fees?.total_fee_percentage),
  };

  function mapWallets(wallets: WebacyTradingLiteWallet[]): WebacyMappedWallet[] {
    return wallets.map((wallet) => ({
      address:
        typeof wallet.address === "string" && wallet.address !== ""
          ? wallet.address
          : null,
      initiallyAcquiredPct: finiteNumber(wallet.initiallyAcquiredPercentage),
      currentHoldingPct: finiteNumber(wallet.currentHoldingPercentage),
    }));
  }
  const sniperWallets = mapWallets(
    sniperAddresses.filter(
      (entry): entry is WebacyTradingLiteWallet =>
        typeof entry === "object" && entry !== null,
    ),
  );
  const bundlerWallets = mapWallets(bundlerAddresses.filter(value => value && typeof value === "object"));

  const hasSignal =
    (details && Object.values(details).some(value => value !== null)) ||
    holderCount !== null ||
    top10HolderPct !== null ||
    sniperAddresses.length > 0 ||
    bundlerAddresses.length > 0 ||
    sniperPct !== null ||
    bundlerPct !== null ||
    finiteNumber(data.DevHoldingPercentage) !== null ||
    buySellTaxes.hasBuyTax !== null ||
    buySellTaxes.hasSellTax !== null ||
    buySellTaxes.hasTransferTax !== null ||
    buySellTaxes.buyTaxPct !== null ||
    buySellTaxes.sellTaxPct !== null ||
    buySellTaxes.transferTaxPct !== null ||
    poolFees.tradeFeePct !== null ||
    poolFees.totalFeePct !== null ||
    totalEffectiveFeePct !== null ||
    sniperConfidence !== null ||
    devLaunched24Hours !== null ||
    deployerAddress !== null ||
    dexScreenerPaid !== null;

  if (!hasSignal) {
    return {
      metrics: null,
      top10HolderPct,
      mintable:
        typeof data.mintable === "boolean" ? data.mintable : null,
      freezable:
        typeof data.freezable === "boolean" ? data.freezable : null,
      deployerAddress,
      dexScreenerPaid,
      totalEffectiveFeePct,
      error: null,
    };
  }

  return {
    metrics: {
      ...details,
      pumpCurvePct: null,
      holderCount,
      // trading-lite returns a single Top10 aggregate, not per-wallet %.
      topHolderPercentages: top10HolderPct !== null ? [top10HolderPct] : [],
      averageTopHolderAgeWeeks: null,
      snipers: {
        count: sniperAddresses.length > 0 ? sniperAddresses.length : null,
        percentage: sniperPct ?? sniperLaunchPct,
      },
      bundlers: {
        count: bundlerAddresses.length > 0 ? bundlerAddresses.length : null,
        percentage: bundlerPct,
        initialPercentage: bundlerInitialPct,
      },
      insiders: { count: null, percentage: null },
      freshWallets: {
        count: null,
        percentage: null,
        initialPercentage: null,
      },
      devPercentage: finiteNumber(data.DevHoldingPercentage),
      sniperConfidence,
      dexScreenerPaid,
      deployerAddress,
      devLaunched24Hours,
      buySellTaxes,
      poolFees,
      totalEffectiveFeePct,
      sniperAddresses: sniperWallets,
      bundlerAddresses: bundlerWallets,
    },
    top10HolderPct,
    mintable: typeof data.mintable === "boolean" ? data.mintable : null,
    freezable: typeof data.freezable === "boolean" ? data.freezable : null,
    deployerAddress,
    dexScreenerPaid,
    totalEffectiveFeePct,
    error: null,
  };
}

type Cache<T> = WeakMap<typeof fetch, Map<string, { expiresAt: number; result: Promise<T> }>>;
let liteCache: Cache<WebacyScanResult> = new WeakMap();
let detailCache: Cache<WebacyDisplayMetrics> = new WeakMap();

// Share in-flight requests across simultaneous bot calls. Lite-only scans must never
// initiate or await an optional request, even on the same mint.
function cached<T>(cache: Cache<T>, fetchImpl: typeof fetch, key: string, ttlMs: number,
  load: () => Promise<T>): Promise<T> {
  let entries = cache.get(fetchImpl);
  if (!entries) {
    entries = new Map();
    cache.set(fetchImpl, entries);
  }
  const existing = entries.get(key);
  if (existing && existing.expiresAt > Date.now()) return existing.result;
  const result = load();
  entries.delete(key);
  entries.set(key, { expiresAt: Date.now() + ttlMs, result });
  if (entries.size > 500) entries.delete(entries.keys().next().value!);
  return result;
}

async function fetchWebacyJson<T>(
  url: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  optional = false,
): Promise<{ data: T | null; error: string | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), optional ? 2_500 : 12_000);
  try {
    const response = await fetchImpl(url, {
      redirect: "error",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "ScannyMemecoinScanner/1.0",
        "x-api-key": apiKey,
      },
    });
    if (!response.ok) {
      if (!optional) recordOperationSignal("webacy", false, "Provider request failed.");
      return { data: null, error: `HTTP ${response.status}` };
    }
    try {
      const data = (await response.json()) as T;
      if (!optional) recordOperationSignal("webacy", true);
      return { data, error: null };
    } catch {
      if (!optional) recordOperationSignal("webacy", false, "Provider returned invalid data.");
      return { data: null, error: "invalid JSON response" };
    }
  } catch (error) {
    if (!optional) recordOperationSignal("webacy", false, "Provider request failed.");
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

interface HolderAnalysis {
  token_address?: string;
  data_availability?: string;
  first_buyers_analysis?: {
    unique_buyers_count?: number;
    buyers_still_holding_count?: number;
    current_holding_percentage?: number;
  };
}

interface TokenHistory {
  metadata?: { chain?: string; contract_address?: string };
  risk?: { overallRisk?: number; analyzed?: boolean };
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function percentage(value: unknown): number | null {
  const n = finiteNumber(value);
  return n !== null && n >= 0 && n <= 100 ? n : null;
}

async function fetchDetails(mint: string, apiKey: string, fetchImpl: typeof fetch,
  date: string): Promise<WebacyDisplayMetrics> {
  const encoded = encodeURIComponent(mint);
  const [{ data: holders }, { data: history }] = await Promise.all([
    fetchWebacyJson<HolderAnalysis>(
      `https://api.webacy.com/holder-analysis/${encoded}?chain=sol`, apiKey, fetchImpl, true),
    fetchWebacyJson<TokenHistory>(
      `https://api.webacy.com/tokens/${encoded}?chain=sol&metrics-date=${date}`, apiKey, fetchImpl, true),
  ]);
  // These endpoints can return HTTP 200 with unavailable data. Never turn
  // missing evidence into a zero risk score or classify early buyers as insiders.
  const first = holders && !holders.data_availability &&
    (!holders.token_address || holders.token_address === mint) ? holders.first_buyers_analysis : null;
  const buyers = count(first?.unique_buyers_count);
  const remaining = count(first?.buyers_still_holding_count);
  const metadata = history?.metadata;
  const risk = history?.risk;
  const validToken = (!metadata?.contract_address || metadata.contract_address === mint) &&
    (!metadata?.chain || /^(sol|solana)$/i.test(metadata.chain));
  return {
    webacyRisk: validToken && risk?.analyzed !== false ? percentage(risk?.overallRisk) : null,
    earlyBuyers: buyers,
    earlyHoldingPct: percentage(first?.current_holding_percentage),
    earlyRetention: buyers !== null && remaining !== null && remaining > buyers ? null : remaining,
  };
}

export async function fetchWebacyScanMetrics(
  mint: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  includeDetails = false,
): Promise<WebacyScanResult> {
  if (!apiKey.trim()) return { ...mapWebacyTradingLiteToMetrics(null), error: "API key not configured" };
  const lite = cached(liteCache, fetchImpl, mint, 60_000, async () => {
    const url = `https://api.webacy.com/trading-lite/${encodeURIComponent(mint)}?chain=sol`;
    const { data, error } = await fetchWebacyJson<WebacyTradingLiteResponse>(url, apiKey, fetchImpl);
    const mapped = mapWebacyTradingLiteToMetrics(data);
    return error ? { ...mapped, error } : mapped;
  });
  if (!includeDetails) return lite;

  const utcDate = new Date().toISOString().slice(0, 10).split("-").reverse().join("-");
  const [base, details] = await Promise.all([
    lite,
    cached(detailCache, fetchImpl, mint + ":" + utcDate, 300_000,
      () => fetchDetails(mint, apiKey, fetchImpl, utcDate)),
  ]);
  const metrics = base.metrics
    ? { ...base.metrics, ...details }
    : mapWebacyTradingLiteToMetrics({}, details).metrics;
  return { ...base, metrics };
}

export function resetWebacyCacheForTests(): void {
  liteCache = new WeakMap();
  detailCache = new WeakMap();
}
