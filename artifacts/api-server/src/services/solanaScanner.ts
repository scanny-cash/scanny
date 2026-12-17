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
  riskScore: number | null;
  riskLevel: "low" | "medium" | "high" | "critical";
  riskFlags: string[];
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
  lpBurnedPct: number | null;
  isPumpFun: boolean;
  pairCreatedAt: string | null;
  imageUrl: string | null;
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

export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface PhanesRickEmbedPayload {
  title: string;
  url: string;
  description: string;
  color: number;
  thumbnailUrl?: string;
  fields: DiscordEmbedField[];
  footerText: string;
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
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "SolanaMemecoinScanner/1.0",
        ...(options.headers ?? {}),
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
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

async function fetchTop10HolderPctFromRpc(mint: string): Promise<number | null> {
  const rpcUrl =
    process.env["SOLANA_RPC_URL"] || "https://api.mainnet-beta.solana.com";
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

export async function scanSolanaTokenLive(
  rawMint: string,
): Promise<LiveTokenAnalytics> {
  const mint = rawMint.trim();
  if (!isValidSolanaAddress(mint)) {
    throw new Error(`Invalid Solana mint address: ${mint}`);
  }

  const dataSources: string[] = [];

  const [dexData, rugData, top10RpcPct] = await Promise.all([
    fetchJsonWithTimeout<{ pairs?: DexScreenerPair[] }>(
      `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(mint)}`,
      {},
      6000,
    ),
    fetchJsonWithTimeout<RugCheckSummary>(
      `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(mint)}/report/summary`,
      {},
      4500,
    ),
    fetchTop10HolderPctFromRpc(mint),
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

  const priceUsd = Number(topPair.priceUsd ?? 0);
  const marketCapUsd = Number(topPair.marketCap ?? topPair.fdv ?? 0);
  const fdvUsd = topPair.fdv ?? null;
  const liquidityUsd = Number(topPair.liquidity?.usd ?? 0);

  const riskFlags: string[] = [];
  let riskScore: number | null = null;
  let mintAuthorityRevoked: boolean | null = true;
  let freezeAuthorityRevoked: boolean | null = true;
  let lpBurnedPct: number | null = null;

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
    if (top10RpcPct > 35 && !riskFlags.some((f) => f.toLowerCase().includes("holder"))) {
      riskFlags.push(`Top 10 holders own ${top10RpcPct}%`);
    }
  }

  if (liquidityUsd < 15_000) {
    riskFlags.push(`Low liquidity (${formatCompactUsd(liquidityUsd)})`);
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
    top10HolderPct: top10RpcPct,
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
    imageUrl: topPair.info?.imageUrl ?? null,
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

export function buildPhanesRickEmbed(
  scan: LiveTokenAnalytics,
  callContext?: {
    firstCallerName: string;
    firstCallMcUsd: number;
    athMultiplier: number;
    callerCertified: boolean;
    vaultBuyTriggered?: boolean;
  },
  previousScan?: {
    fdvUsd: number | null;
    scannedAt: Date | string;
  },
): PhanesRickEmbedPayload {
  const colorByRisk: Record<LiveTokenAnalytics["riskLevel"], number> = {
    low: 0x10b981,
    medium: 0xf59e0b,
    high: 0xf97316,
    critical: 0xef4444,
  };

  const riskBadge =
    scan.riskLevel === "low"
      ? "LOW RISK"
      : scan.riskLevel === "medium"
        ? "MEDIUM RISK"
        : scan.riskLevel === "high"
          ? "HIGH RISK"
          : "CRITICAL RISK";

  const securityLine = [
    `Mint ${scan.mintAuthorityRevoked === false ? "Active" : "Revoked"}`,
    `Freeze ${scan.freezeAuthorityRevoked === false ? "Active" : "Revoked"}`,
    scan.lpBurnedPct !== null ? `LP ${scan.lpBurnedPct}%` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const currentFdv = scan.fdvUsd;
  const previousFdv = previousScan?.fdvUsd ?? null;
  const comparisonAge = previousScan
    ? formatRickElapsed(Date.now() - new Date(previousScan.scannedAt).getTime())
    : null;
  const fdvLine =
    previousFdv !== null &&
    previousFdv !== undefined &&
    comparisonAge !== null
      ? `💎 FDV: **${formatRickUsd(previousFdv)} ➡️ ${formatRickUsd(currentFdv)}** [${comparisonAge}]`
      : `💎 FDV: **${formatRickUsd(currentFdv)}**`;

  const topHolderLine =
    scan.top10HolderPct !== null
      ? `👥 Top 10: **${scan.top10HolderPct}%**`
      : null;

  const description = [
    fdvLine,
    `📊 Vol: **${formatRickUsd(scan.volume24hUsd)}** · Age: **${formatAge(scan.pairCreatedAt)}**`,
    `🚀 5M: **${formatRickUsd(scan.volume5mUsd)}** · **${formatPct(scan.priceChange5m)}**${scan.buys5m !== null && scan.sells5m !== null ? ` · **B ${scan.buys5m} / S ${scan.sells5m}**` : ""}`,
    topHolderLine,
    `🛡️ **${riskBadge}**${securityLine ? ` · ${securityLine}` : ""}`,
    `💧 Liq: **${formatRickUsd(scan.liquidityUsd)}** · Price: **${formatRickUsd(scan.priceUsd)}**`,
    `CA: \`${scan.mint}\``,
  ]
    .filter(Boolean)
    .join("\n");

  const fields: DiscordEmbedField[] = [
    {
      name: "Security",
      value:
        scan.riskFlags.length > 0
          ? scan.riskFlags.slice(0, 4).map((flag) => `• ${flag}`).join("\n")
          : "No active risk flags detected.",
      inline: false,
    },
  ];

  if (callContext) {
    fields.push({
      name: "Call Tracker & Vault Routing",
      value: [
        `First: **${callContext.firstCallerName}** ${callContext.callerCertified ? "[CERTIFIED]" : "[UNVERIFIED]"}`,
        `Entry: **${formatRickUsd(callContext.firstCallMcUsd)}** · ATH: **${callContext.athMultiplier.toFixed(2)}x**`,
        callContext.vaultBuyTriggered
          ? "3-Vault: **Simulated buy across Alpha, Beta, Gamma**"
          : "3-Vault: Analytics only",
      ].join("\n"),
      inline: false,
    });
  }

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

  fields.push({
    name: "Chart",
    value: chartLinks.join(" · "),
    inline: true,
  });
  if (moreLinks.length > 0) {
    fields.push({
      name: "More",
      value: moreLinks.join(" · "),
      inline: true,
    });
  }

  return {
    title: `🆕 💊 ${scan.name.toUpperCase()} IN PUBLIC - $${scan.symbol.toUpperCase()}`,
    url: scan.links.dexscreener,
    description: `${scan.isPumpFun ? "🪙 Pump.fun token\n" : ""}${description}\n📈 DEX: **${scan.dexId ?? "Solana"}**`,
    color: colorByRisk[scan.riskLevel],
    ...(scan.imageUrl ? { thumbnailUrl: scan.imageUrl } : {}),
    fields,
    footerText: `Solana Scanner · Data: ${scan.dataSources.join(", ")}`,
    timestamp: scan.fetchedAt,
  };
}

function formatRickUsd(value: number | null | undefined): string {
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

function formatRickElapsed(durationMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
  if (totalMinutes < 1) return "<1m";
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
