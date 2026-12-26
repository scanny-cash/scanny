import { DEFAULT_FIELDS, SCAN_FIELDS } from "../../../../shared/scanDisplay.mjs";
import {
  formatRiskLabel,
  type RiskLevel,
} from "./botPresentation";
import type {
  DiscordEmbedField,
  LiveTokenAnalytics,
  ScannerEmbedPayload,
  SolanaTrackerMetrics,
} from "./solanaScanner";

export type ScanCardSpan =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; label: string; url: string }
  | { type: "codeLink"; label: string; url: string };

export type ScanCardLine = ScanCardSpan[];

export interface ScanCardSection {
  name: string;
  lines: ScanCardLine[];
  /** One stable ID per rendered line, including the mandatory risk summary. */
  fieldIds?: string[];
}

export interface ScanCardThesis {
  name: string;
  value: string;
}

export interface ScanFirstCallContext {
  firstCallPerformance?: {
    username: string;
    avatarUrl?: string | null;
    entryMarketCapUsd: number;
    callAge: string;
    currentMultiplier: number;
    peakMultiplier: number;
  };
}

export interface ScanInitialSnapshot {
  fdvUsd: number | null;
  scannedAt: Date | string;
}

export interface CanonicalScanCard {
  heading: ScanCardLine;
  warning: string | null;
  mint: string;
  thumbnailUrl: string | null;
  color: number;
  sections: ScanCardSection[];
  footerText: string;
  footerIconUrl?: string;
}

export const SCAN_CARD_THESIS_PREFIX = "📝 Thesis · ";

const textSpan = (text: string): ScanCardSpan => ({ type: "text", text });
const boldSpan = (text: string): ScanCardSpan => ({ type: "bold", text });
const codeSpan = (text: string): ScanCardSpan => ({ type: "code", text });
const linkSpan = (label: string, url: string): ScanCardSpan => ({
  type: "link",
  label,
  url,
});
const codeLinkSpan = (label: string, url: string): ScanCardSpan => ({
  type: "codeLink",
  label,
  url,
});

export function toSafeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function formatScanUsd(value: number | null | undefined): string {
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

export function formatScanCount(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
    value,
  );
}

export function formatMetricPct(value: number): string {
  const abs = Math.abs(value);
  const decimals = abs >= 1 ? 1 : abs >= 0.1 ? 2 : 3;
  return String(Number(value.toFixed(decimals)));
}

export function formatScanPct(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "0.0%";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

export function formatScanAge(isoDate: string | null): string {
  if (!isoDate) return "Unknown";
  const diffMs = Math.max(0, Date.now() - new Date(isoDate).getTime());
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

export function formatScanElapsed(durationMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
  if (totalMinutes < 1) return "<1m";
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function buildDumpVsHoldLine(
  snipers: Array<{
    address: string | null;
    initiallyAcquiredPct: number | null;
    currentHoldingPct: number | null;
  }>,
  bundlers: Array<{
    address: string | null;
    initiallyAcquiredPct: number | null;
    currentHoldingPct: number | null;
  }>,
): ScanCardLine | null {
  const summarize = (
    wallets: Array<{
      address: string | null;
      initiallyAcquiredPct: number | null;
      currentHoldingPct: number | null;
    }>,
  ) => {
    if (wallets.length === 0) return null;
    let dumped = 0;
    let holding = 0;
    for (const wallet of wallets) {
      const current = wallet.currentHoldingPct;
      if (current === null) continue;
      if (current <= 0) dumped += 1;
      else holding += 1;
    }
    return { dumped, holding };
  };
  const sniperSummary = summarize(snipers);
  const bundlerSummary = summarize(bundlers);
  if (!sniperSummary && !bundlerSummary) return null;
  const parts: string[] = [];
  if (sniperSummary) {
    parts.push(`🎯 ${sniperSummary.dumped} dumped / ${sniperSummary.holding} holding`);
  }
  if (bundlerSummary) {
    parts.push(`📦 ${bundlerSummary.dumped} dumped / ${bundlerSummary.holding} holding`);
  }
  return [textSpan(parts.join(" · "))];
}

function buildTaxFeeLine(
  analytics: SolanaTrackerMetrics | null,
  scanTotalEffectiveFeePct: number | null | undefined,
): ScanCardLine | null {
  const taxes = analytics?.buySellTaxes;
  const taxParts: string[] = [];
  if (taxes?.buyTaxPct !== null && taxes?.buyTaxPct !== undefined) {
    taxParts.push(`buy ${taxes.buyTaxPct}%`);
  }
  if (taxes?.sellTaxPct !== null && taxes?.sellTaxPct !== undefined) {
    taxParts.push(`sell ${taxes.sellTaxPct}%`);
  }
  if (taxes?.transferTaxPct !== null && taxes?.transferTaxPct !== undefined) {
    taxParts.push(`transfer ${taxes.transferTaxPct}%`);
  }
  const feePct = analytics?.totalEffectiveFeePct ?? scanTotalEffectiveFeePct ?? null;
  if (taxParts.length === 0 && feePct === null) return null;
  const spans: ScanCardLine = [];
  if (taxParts.length > 0) {
    spans.push(textSpan(`💰 Tax: ${taxParts.join(" · ")}`));
  }
  if (feePct !== null) {
    if (spans.length > 0) spans.push(textSpan(" · "));
    spans.push(textSpan("💸 Fee: "), boldSpan(`${formatMetricPct(feePct)}%`));
  }
  return spans;
}

function buildDeployerLine(
  deployerAddress: string | null,
  dexScreenerPaid: boolean | null,
): ScanCardLine | null {
  if (!deployerAddress && dexScreenerPaid !== true) return null;
  const spans: ScanCardLine = [];
  if (deployerAddress) {
    const shortDeployer = `${deployerAddress.slice(0, 4)}…${deployerAddress.slice(-4)}`;
    const solscanAccountUrl = `https://solscan.io/account/${encodeURIComponent(deployerAddress)}`;
    spans.push(
      textSpan("👤 Deployer: "),
      codeLinkSpan(shortDeployer, solscanAccountUrl),
    );
  }
  if (dexScreenerPaid === true) {
    if (spans.length > 0) spans.push(textSpan(" · "));
    spans.push(textSpan("💎 DexScreener paid"));
  }
  return spans.length > 0 ? spans : null;
}

function joinLinkSpans(links: Array<{ label: string; url: string }>): ScanCardLine {
  const spans: ScanCardLine = [];
  links.forEach((link, index) => {
    if (index > 0) spans.push(textSpan(" · "));
    spans.push(linkSpan(link.label, link.url));
  });
  return spans;
}

/**
 * Single source of truth for token scan cards across Discord and Telegram.
 * Only optional metric lines can be hidden. Group order, risk assessment,
 * warnings, identity and first-call attribution are shared across audiences.
 */
export function buildCanonicalScanCard(
  scan: LiveTokenAnalytics,
  callContext?: ScanFirstCallContext,
  initialScan?: ScanInitialSnapshot,
  fields: readonly string[] = DEFAULT_FIELDS,
): CanonicalScanCard {
  const currentFdv = scan.fdvUsd;
  const initialFdv = initialScan?.fdvUsd ?? null;
  const comparisonAge = initialScan
    ? formatScanElapsed(Date.now() - new Date(initialScan.scannedAt).getTime())
    : null;
  const fdvLine: ScanCardLine =
    initialFdv !== null &&
    initialFdv !== undefined &&
    comparisonAge !== null
      ? [
          textSpan(`💎 FDV: ${formatScanUsd(initialFdv)} ➡️ `),
          boldSpan(formatScanUsd(currentFdv)),
          textSpan(` [${comparisonAge}]`),
        ]
      : [textSpan("💎 FDV: "), boldSpan(formatScanUsd(currentFdv))];

  const analytics = scan.solanaTrackerMetrics;
  const riskLabel = formatRiskLabel(scan.riskLevel as RiskLevel, scan.riskScore);

  const pumpProgress: ScanCardLine | null =
    scan.isPumpFun &&
    analytics !== null &&
    analytics.pumpCurvePct !== null &&
    analytics.pumpCurvePct !== undefined
      ? [
          textSpan("⏳ "),
          boldSpan(`${analytics.pumpCurvePct.toFixed(0)}%`),
          textSpan(" @ Pump"),
        ]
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
  const topHolderPcts = analytics?.topHolderPercentages ?? [];
  let topHolderLine: ScanCardLine | null = null;
  if (topHolderPcts.length > 0 || top10Pct !== null) {
    const spans: ScanCardLine = [textSpan("👥 TH: ")];
    topHolderPcts.forEach((percentage, index) => {
      if (index > 0) spans.push(textSpan(" · "));
      spans.push(boldSpan(percentage.toFixed(1)));
    });
    if (top10Pct !== null) {
      spans.push(
        textSpan(topHolderPcts.length > 0 ? " [" : "["),
        boldSpan(`${top10Pct.toFixed(1)}%`),
        textSpan("]"),
      );
    }
    topHolderLine = spans;
  }

  const holderCount = analytics?.holderCount ?? null;
  const averageHolderAgeWeeks = analytics?.averageTopHolderAgeWeeks ?? null;
  const holderAgeLine: ScanCardLine | null =
    holderCount !== null || averageHolderAgeWeeks !== null
      ? [
          textSpan("🤝 Total: "),
          boldSpan(holderCount !== null ? formatScanCount(holderCount) : "N/A"),
          ...(averageHolderAgeWeeks !== null
            ? [
                textSpan(" · avg "),
                boldSpan(`${Math.round(averageHolderAgeWeeks)}w`),
                textSpan(" top-wallet age"),
              ]
            : []),
        ]
      : null;

  const bundlers = analytics?.bundlers;
  let bundleLine: ScanCardLine | null = null;
  if (
    bundlers &&
    (bundlers.count !== null ||
      bundlers.percentage !== null ||
      bundlers.initialPercentage !== null)
  ) {
    const spans: ScanCardLine = [
      textSpan(
        `📦 Bundlers: ${bundlers.count !== null ? bundlers.count : ""}`,
      ),
    ];
    const sep = bundlers.count !== null ? " · " : "";
    if (bundlers.initialPercentage !== null && bundlers.percentage !== null) {
      spans.push(
        textSpan(sep),
        boldSpan(
          `${formatMetricPct(bundlers.initialPercentage)}% → ${formatMetricPct(bundlers.percentage)}%`,
        ),
      );
    } else if (bundlers.percentage !== null) {
      spans.push(textSpan(sep), boldSpan(`${formatMetricPct(bundlers.percentage)}%`));
    } else if (bundlers.initialPercentage !== null) {
      spans.push(
        textSpan(`${sep}initial `),
        boldSpan(`${formatMetricPct(bundlers.initialPercentage)}%`),
      );
    }
    bundleLine = spans;
  }

  const snipers = analytics?.snipers;
  let sniperLine: ScanCardLine | null = null;
  if (snipers && (snipers.count !== null || snipers.percentage !== null)) {
    const spans: ScanCardLine = [
      textSpan(`🎯 Snipers: ${snipers.count !== null ? snipers.count : ""}`),
    ];
    if (snipers.percentage !== null) {
      spans.push(
        textSpan(snipers.count !== null ? " · " : ""),
        boldSpan(`${formatMetricPct(snipers.percentage)}%`),
      );
    }
    if (
      analytics?.sniperConfidence !== null &&
      analytics?.sniperConfidence !== undefined
    ) {
      spans.push(
        textSpan(" · conf "),
        boldSpan(String(Math.round(analytics.sniperConfidence))),
      );
    }
    sniperLine = spans;
  }

  const freshWallets = analytics?.freshWallets;
  let freshLine: ScanCardLine | null = null;
  if (
    freshWallets &&
    (freshWallets.count !== null ||
      freshWallets.percentage !== null ||
      freshWallets.initialPercentage !== null)
  ) {
    const spans: ScanCardLine = [
      textSpan(
        `🌱 Fresh: ${freshWallets.count !== null ? freshWallets.count : ""}`,
      ),
    ];
    let hasPrev = freshWallets.count !== null;
    if (freshWallets.percentage !== null) {
      spans.push(
        textSpan(hasPrev ? " · " : ""),
        boldSpan(`${formatMetricPct(freshWallets.percentage)}%`),
      );
      hasPrev = true;
    }
    if (freshWallets.initialPercentage !== null) {
      spans.push(
        textSpan(hasPrev ? " · initial " : "initial "),
        boldSpan(`${formatMetricPct(freshWallets.initialPercentage)}%`),
      );
    }
    freshLine = spans;
  }

  const insiders = analytics?.insiders;
  let insiderLine: ScanCardLine | null = null;
  if (insiders && (insiders.count !== null || insiders.percentage !== null)) {
    const spans: ScanCardLine = [
      textSpan(`🧬 Insiders: ${insiders.count !== null ? insiders.count : ""}`),
    ];
    if (insiders.percentage !== null) {
      spans.push(
        textSpan(insiders.count !== null ? " · " : ""),
        boldSpan(`${formatMetricPct(insiders.percentage)}%`),
      );
    }
    insiderLine = spans;
  }

  const devLine: ScanCardLine | null =
    analytics?.devPercentage !== null && analytics?.devPercentage !== undefined
      ? [textSpan("🧑‍💻 DEV: "), boldSpan(`${formatMetricPct(analytics.devPercentage)}%`)]
      : null;

  const dumpVsHoldLine = buildDumpVsHoldLine(
    analytics?.sniperAddresses ?? [],
    analytics?.bundlerAddresses ?? [],
  );
  const taxFeeLine = buildTaxFeeLine(analytics, scan.totalEffectiveFeePct);
  const deployerLine = buildDeployerLine(
    analytics?.deployerAddress ?? scan.deployerAddress ?? null,
    analytics?.dexScreenerPaid ?? scan.dexScreenerPaid ?? null,
  );

  const webacyRisk = analytics?.webacyRisk;
  const earlyBuyerParts: string[] = [];
  const buyers = analytics?.earlyBuyers;
  const retained = analytics?.earlyRetention;
  if (retained != null) {
    const total = buyers != null ? ` of ${formatScanCount(buyers)}` : "";
    earlyBuyerParts.push(`${formatScanCount(retained)}${total} holding`);
  } else if (buyers != null) {
    earlyBuyerParts.push(formatScanCount(buyers));
  }
  if (analytics?.earlyHoldingPct != null) {
    earlyBuyerParts.push(`${Number(analytics.earlyHoldingPct.toFixed(1))}% of supply`);
  }

  const chartLinks = [
    { label: "DEX", url: toSafeHttpsUrl(scan.links.dexscreener) },
    { label: "Photon", url: toSafeHttpsUrl(scan.links.photon) },
  ].filter((link): link is { label: string; url: string } => Boolean(link.url));

  const moreLinks = [
    { label: "Birdeye", url: toSafeHttpsUrl(scan.links.birdeye) },
    { label: "Solscan", url: toSafeHttpsUrl(scan.links.solscan) },
    { label: "RugCheck", url: toSafeHttpsUrl(scan.links.rugcheck) },
    scan.isPumpFun
      ? { label: "Pump.fun", url: toSafeHttpsUrl(scan.links.pumpfun) }
      : null,
    scan.links.website
      ? { label: "Web", url: toSafeHttpsUrl(scan.links.website) }
      : null,
    scan.links.twitter
      ? { label: "X", url: toSafeHttpsUrl(scan.links.twitter) }
      : null,
    scan.links.telegram
      ? { label: "Telegram", url: toSafeHttpsUrl(scan.links.telegram) }
      : null,
  ].filter(
    (link): link is { label: string; url: string } => Boolean(link?.url),
  );

  // Missing market data is stored as zero by the scanner. Omit these
  // optional rows when there is no positive quote.
  const linesById: Record<string, ScanCardLine | null> = {
    price: scan.priceUsd > 0
      ? [textSpan("💵 Price: "), boldSpan(formatScanUsd(scan.priceUsd))] : null,
    marketCap: scan.marketCapUsd > 0
      ? [textSpan("🏷️ Market cap: "), boldSpan(formatScanUsd(scan.marketCapUsd))] : null,
    liquidity: scan.liquidityUsd > 0
      ? [textSpan("💧 Liquidity: "), boldSpan(formatScanUsd(scan.liquidityUsd))] : null,
    curve: pumpProgress,
    fdv: fdvLine,
    volume: [
      textSpan("📊 Vol: "),
      boldSpan(formatScanUsd(scan.volume24hUsd)),
      textSpan(" · Age: "),
      boldSpan(formatScanAge(scan.pairCreatedAt)),
    ],
    flow: [
      textSpan("🚀 5M: "),
      boldSpan(formatScanUsd(scan.volume5mUsd)),
      textSpan(" · "),
      boldSpan(formatScanPct(scan.priceChange5m)),
      ...(scan.buys5m !== null && scan.sells5m !== null
        ? [textSpan(" · "), boldSpan(`B ${scan.buys5m} / S ${scan.sells5m}`)]
        : []),
    ],
    topHolders: topHolderLine,
    holders: holderAgeLine,
    risk: [textSpan("🛡 "), boldSpan(riskLabel)],
    earlyBuyers: earlyBuyerParts.length
      ? [textSpan("⏱️ Early buyers: "), boldSpan(earlyBuyerParts.join(" · "))]
      : null,
    webacyRisk: webacyRisk != null
      ? [textSpan("🔎 Webacy risk: "), boldSpan(`${Number(webacyRisk.toFixed(1))} / 100`)]
      : null,
    bundlers: bundleLine,
    snipers: sniperLine,
    fresh: freshLine,
    insiders: insiderLine,
    dev: devLine,
    dumpHold: dumpVsHoldLine,
    taxes: taxFeeLine,
    deployer: deployerLine,
    chartLinks: chartLinks.length
      ? [textSpan("📈 Chart: "), ...joinLinkSpans(chartLinks)]
      : null,
    moreLinks: moreLinks.length
      ? [textSpan("🧰 More: "), ...joinLinkSpans(moreLinks)]
      : null,
  };

  // The shared catalog determines ordering, regardless of toggle order.
  const selected = new Set(fields);
  const groups: Record<string, string[]> = {
    Market: [], Holders: [], Risk: ["risk"], Links: [],
  };
  for (const { id, group } of SCAN_FIELDS) {
    if (selected.has(id) && linesById[id]) groups[group]!.push(id);
  }
  const sections = Object.entries(groups)
    .filter(([, ids]) => ids.length > 0)
    .map(([name, fieldIds]) => ({
      name,
      fieldIds,
      lines: fieldIds.map((id) => linesById[id]!),
    }));

  const firstCall = callContext?.firstCallPerformance;
  const footerText = firstCall
    ? `🏆 @${firstCall.username} called at ${formatScanUsd(firstCall.entryMarketCapUsd)} · ${firstCall.callAge} · Current ${firstCall.currentMultiplier.toFixed(2)}x · Peak ${firstCall.peakMultiplier.toFixed(2)}x`
    : "";

  return {
    heading: [
      textSpan("🆕 💊 "),
      boldSpan(`${scan.name.toUpperCase()} - $${scan.symbol.toUpperCase()}`),
    ],
    warning: scan.analyticsWarning ?? null,
    mint: scan.mint,
    thumbnailUrl: toSafeHttpsUrl(scan.imageUrl),
    color: 0x44e0b6,
    sections,
    footerText,
    ...(firstCall?.avatarUrl ? { footerIconUrl: firstCall.avatarUrl } : {}),
  };
}

export function renderScanLineDiscord(line: ScanCardLine): string {
  return line
    .map((span) => {
      switch (span.type) {
        case "text":
          return span.text;
        case "bold":
          return `**${span.text}**`;
        case "code":
          return `\`${span.text}\``;
        case "link":
          return `[${span.label}](${span.url})`;
        case "codeLink":
          return `[\`${span.label}\`](${span.url})`;
      }
    })
    .join("");
}

export function renderScanCardDiscordEmbed(
  card: CanonicalScanCard,
): ScannerEmbedPayload {
  const fields: DiscordEmbedField[] = card.sections.map((section) => ({
    name: section.name,
    value: section.lines.map(renderScanLineDiscord).join("\n"),
    inline: false,
  }));

  const descriptionGroups = [
    card.warning,
    `\`\`\`${card.mint}\`\`\``,
  ].filter((group): group is string => Boolean(group));

  return {
    title: renderScanLineDiscord(card.heading),
    url: "",
    description: descriptionGroups.join("\n\n"),
    color: card.color,
    thumbnailUrl: card.thumbnailUrl ?? undefined,
    fields,
    footerText: card.footerText,
    ...(card.footerIconUrl ? { footerIconUrl: card.footerIconUrl } : {}),
    timestamp: "",
  };
}

export function escapeTelegramScanHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderScanLineTelegram(line: ScanCardLine): string {
  return line
    .map((span) => {
      switch (span.type) {
        case "text":
          return escapeTelegramScanHtml(span.text);
        case "bold":
          return `<b>${escapeTelegramScanHtml(span.text)}</b>`;
        case "code":
          return `<code>${escapeTelegramScanHtml(span.text)}</code>`;
        case "link":
          return `<a href="${escapeTelegramScanHtml(span.url)}">${escapeTelegramScanHtml(span.label)}</a>`;
        case "codeLink":
          return `<a href="${escapeTelegramScanHtml(span.url)}"><code>${escapeTelegramScanHtml(span.label)}</code></a>`;
      }
    })
    .join("");
}

export function renderScanCardTelegramHtml(
  card: CanonicalScanCard,
  options?: {
    footerTextOverride?: string;
    theses?: ScanCardThesis[];
  },
): string {
  const headerParts = [
    renderScanLineTelegram(card.heading),
    card.warning ? escapeTelegramScanHtml(card.warning) : null,
    `<code>${escapeTelegramScanHtml(card.mint)}</code>`,
  ].filter((part): part is string => Boolean(part));

  const footerText =
    options?.footerTextOverride !== undefined
      ? options.footerTextOverride
      : card.footerText;

  const blocks: string[] = [
    headerParts.join("\n"),
    ...card.sections.map(
      (section) =>
        `<b>${escapeTelegramScanHtml(section.name)}</b>\n${section.lines
          .map(renderScanLineTelegram)
          .join("\n")}`,
    ),
    ...(footerText ? [escapeTelegramScanHtml(footerText)] : []),
    ...(options?.theses ?? []).map(
      (thesis) =>
        `<b>${escapeTelegramScanHtml(thesis.name)}</b>\n${escapeTelegramScanHtml(thesis.value)}`,
    ),
  ];

  return blocks.join("\n\n").slice(0, 3900);
}

/**
 * Replace or append thesis blocks on an existing Telegram HTML scan card,
 * mirroring `withThesesOnContainer` on Discord.
 */
export function withThesesOnTelegramScanHtml(
  existingHtml: string,
  theses: ScanCardThesis[],
): string {
  const thesisPrefixHtml = `<b>${escapeTelegramScanHtml(SCAN_CARD_THESIS_PREFIX)}`;
  const keptBlocks = existingHtml
    .split("\n\n")
    .filter((block) => !block.startsWith(thesisPrefixHtml));
  const thesisBlocks = theses.map(
    (thesis) =>
      `<b>${escapeTelegramScanHtml(thesis.name)}</b>\n${escapeTelegramScanHtml(thesis.value)}`,
  );
  return [...keptBlocks, ...thesisBlocks].join("\n\n").slice(0, 3900);
}

export function buildScanCardThesisBlocks(
  submissions: Array<{
    submitterDisplayName: string;
    submitterUsername: string;
    thesis: string;
  }>,
  baseCharacters: number,
  escapeText: (value: string) => string = (value) => value,
): ScanCardThesis[] {
  let remaining = Math.max(0, 3600 - baseCharacters);
  const blocks: ScanCardThesis[] = [];
  for (const submission of submissions) {
    if (blocks.length >= 12) break;
    const name =
      `${SCAN_CARD_THESIS_PREFIX}${escapeText(submission.submitterDisplayName)} (@${escapeText(submission.submitterUsername)})`.slice(
        0,
        256,
      );
    const valueLimit = Math.min(1024, remaining - name.length);
    if (valueLimit <= 0) break;
    const escapedThesis = escapeText(submission.thesis);
    const value =
      escapedThesis.length > valueLimit
        ? `${escapedThesis.slice(0, Math.max(0, valueLimit - 1))}…`
        : escapedThesis;
    blocks.push({ name, value });
    remaining -= name.length + value.length;
  }
  return blocks;
}
