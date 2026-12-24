import { recordOperationSignal } from "./operationsHealth";

/** Same shape as SolanaTrackerMetrics — kept local to avoid a circular import. */
export interface WebacyMappedMetrics {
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
  const bundlerWallets = mapWallets(bundlerAddresses);

  const hasSignal =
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

const WEBACY_CACHE_TTL_MS = 60_000;
const WEBACY_CACHE_MAX_ENTRIES = 500;
const webacyCache = new Map<
  string,
  { expiresAt: number; result: Promise<WebacyScanResult> }
>();

async function fetchWebacyJson<T>(
  url: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ data: T | null; error: string | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "ScannyMemecoinScanner/1.0",
        "x-api-key": apiKey,
      },
    });
    if (!response.ok) {
      recordOperationSignal("webacy", false, "Provider request failed.");
      return { data: null, error: `HTTP ${response.status}` };
    }
    try {
      const data = (await response.json()) as T;
      recordOperationSignal("webacy", true);
      return { data, error: null };
    } catch {
      recordOperationSignal("webacy", false, "Provider returned invalid data.");
      return { data: null, error: "invalid JSON response" };
    }
  } catch (error) {
    recordOperationSignal("webacy", false, "Provider request failed.");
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

export function fetchWebacyScanMetrics(
  mint: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<WebacyScanResult> {
  const useSharedCache = fetchImpl === fetch;
  const cached = useSharedCache ? webacyCache.get(mint) : undefined;
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  const url = `https://api.webacy.com/trading-lite/${encodeURIComponent(mint)}?chain=sol`;
  const result = fetchWebacyJson<WebacyTradingLiteResponse>(
    url,
    apiKey,
    fetchImpl,
  ).then(({ data, error }) => {
    if (!data) {
      return {
        metrics: null,
        top10HolderPct: null,
        mintable: null,
        freezable: null,
        deployerAddress: null,
        dexScreenerPaid: null,
        totalEffectiveFeePct: null,
        error: error ?? "no data",
      } satisfies WebacyScanResult;
    }
    return mapWebacyTradingLiteToMetrics(data);
  });

  if (useSharedCache) {
    webacyCache.set(mint, {
      expiresAt: Date.now() + WEBACY_CACHE_TTL_MS,
      result,
    });
  }
  if (useSharedCache && webacyCache.size > WEBACY_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [cachedMint, entry] of webacyCache) {
      if (entry.expiresAt <= now) webacyCache.delete(cachedMint);
    }
    while (webacyCache.size > WEBACY_CACHE_MAX_ENTRIES) {
      const oldestMint = webacyCache.keys().next().value;
      if (oldestMint === undefined) break;
      webacyCache.delete(oldestMint);
    }
  }
  return result;
}

export function resetWebacyCacheForTests(): void {
  webacyCache.clear();
}
