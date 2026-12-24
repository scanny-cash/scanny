import { describe, expect, it } from "vitest";
import { buildScanCardContainer, withThesesOnContainer } from "../services/scanCard";
import {
  buildCanonicalScanCard,
  buildScanCardThesisBlocks,
  renderScanCardDiscordEmbed,
  renderScanCardTelegramHtml,
  withThesesOnTelegramScanHtml,
} from "../services/scanCardModel";
import {
  buildScannerEmbed,
  type LiveTokenAnalytics,
} from "../services/solanaScanner";
import { SCAN_CARD_ACTIONS } from "../services/botPresentation";

function makeFullScan(
  overrides: Partial<LiveTokenAnalytics> = {},
): LiveTokenAnalytics {
  return {
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    symbol: "BONK",
    name: "Bonk",
    pairAddress: "pair-1",
    dexId: "raydium",
    priceUsd: 0.000021,
    marketCapUsd: 3_900_000,
    fdvUsd: 4_100_000,
    liquidityUsd: 955_000,
    volume5mUsd: 10_000,
    volume1hUsd: 180_000,
    volume6hUsd: 1_200_000,
    volume24hUsd: 51_000_000,
    priceChange5m: 1.2,
    priceChange1h: 4.5,
    priceChange6h: 18,
    priceChange24h: 52,
    buys5m: 40,
    sells5m: 18,
    buys24h: 1000,
    sells24h: 700,
    top10HolderPct: 19,
    solanaTrackerMetrics: {
      pumpCurvePct: 91,
      holderCount: 201,
      topHolderPercentages: [3.2, 3, 2.6, 2.5, 2.4],
      averageTopHolderAgeWeeks: 24,
      snipers: { count: 4, percentage: 0.0308 },
      bundlers: { count: 3, percentage: 2.1, initialPercentage: 4.3 },
      insiders: { count: 2, percentage: 1.2 },
      freshWallets: { count: 5, percentage: 4, initialPercentage: 14 },
      devPercentage: 0,
      sniperConfidence: 88,
      deployerAddress: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      dexScreenerPaid: true,
      buySellTaxes: {
        hasBuyTax: true,
        hasSellTax: true,
        hasTransferTax: false,
        buyTaxPct: 3,
        sellTaxPct: 3,
        transferTaxPct: null,
      },
      poolFees: {
        dex: "raydium",
        tradeFeePct: 0.25,
        creatorFeePct: null,
        totalFeePct: 0.25,
      },
      totalEffectiveFeePct: 6.25,
      sniperAddresses: [
        { address: "A", initiallyAcquiredPct: 1, currentHoldingPct: 0 },
        { address: "B", initiallyAcquiredPct: 1, currentHoldingPct: 0.5 },
      ],
      bundlerAddresses: [
        { address: "C", initiallyAcquiredPct: 2, currentHoldingPct: 0 },
      ],
    },
    analyticsWarning: "⚠️ Solana Tracker partial snapshot.",
    riskScore: 12,
    riskLevel: "low",
    riskFlags: [],
    mintAuthorityRevoked: true,
    freezeAuthorityRevoked: true,
    lpBurnedPct: 100,
    isPumpFun: true,
    pairCreatedAt: new Date(Date.now() - 52 * 60_000).toISOString(),
    tokenCreatedAt: null,
    bondingCurvePool: null,
    imageUrl: "https://image.solanatracker.io/token.png",
    fallbackImageUrl: null,
    links: {
      dexscreener: "https://dexscreener.com/solana/bonk",
      birdeye: "https://birdeye.so/token/bonk",
      solscan: "https://solscan.io/token/bonk",
      rugcheck: "https://rugcheck.xyz/tokens/bonk",
      pumpfun: "https://pump.fun/coin/bonk",
      photon: "https://photon-sol.tinyastro.io/en/lp/bonk",
      website: "https://bonk.example",
      twitter: "https://x.com/bonk",
      telegram: "https://t.me/bonk",
    },
    dataSources: ["dexscreener", "webacy"],
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

function stripDiscordMarkup(text: string): string {
  return text
    .replace(/\[`([^`]+)`\]\(([^)]+)\)/g, "$1<$2>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1<$2>")
    .replace(/```([^`]+)```/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\n{2,}/g, "\n\n")
    .trim();
}

function stripTelegramMarkup(html: string): string {
  return html
    .replace(/<a href="([^"]+)"><code>([^<]+)<\/code><\/a>/g, "$2<$1>")
    .replace(/<a href="([^"]+)">([^<]+)<\/a>/g, "$2<$1>")
    .replace(/<\/?(?:b|code)>/g, "")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&")
    .replace(/\n{2,}/g, "\n\n")
    .trim();
}

function extractDiscordContainerTextBlocks(containerJson: Record<string, unknown>): string[] {
  const children = (containerJson.components ?? []) as Array<Record<string, unknown>>;
  const blocks: string[] = [];
  for (const child of children) {
    if (child.type === 10 && typeof child.content === "string") {
      blocks.push(child.content);
    } else if (child.type === 9 && Array.isArray(child.components)) {
      for (const nested of child.components as Array<Record<string, unknown>>) {
        if (nested.type === 10 && typeof nested.content === "string") {
          blocks.push(nested.content);
        }
      }
    }
  }
  return blocks;
}

function extractDiscordButtonLabels(containerJson: Record<string, unknown>): string[] {
  const children = (containerJson.components ?? []) as Array<Record<string, unknown>>;
  const row = children.find((child) => child.type === 1);
  if (!row || !Array.isArray(row.components)) return [];
  return (row.components as Array<Record<string, unknown>>).map((btn) => {
    const emoji = (btn.emoji as { name?: string } | undefined)?.name ?? "";
    const label = String(btn.label ?? "");
    return `${emoji} ${label}`.trim();
  });
}

describe("1:1 Discord and Telegram scan card parity", () => {
  it("renders identical text, sections, FDV delta, links, footer, theses, and buttons", () => {
    const scan = makeFullScan();
    const callContext = {
      firstCallPerformance: {
        username: "laoyski",
        avatarUrl: "https://cdn.example.com/avatar.png",
        entryMarketCapUsd: 42_500,
        callAge: "36m",
        currentMultiplier: 1.5,
        peakMultiplier: 2.0,
      },
    };
    const initialScan = {
      fdvUsd: 2_500_000,
      scannedAt: new Date(Date.now() - 12 * 60_000),
    };
    const theses = buildScanCardThesisBlocks(
      [
        {
          submitterDisplayName: "Alice",
          submitterUsername: "alice",
          thesis: "Strong holder distribution & clean deployer.",
        },
      ],
      0,
    );

    const canonical = buildCanonicalScanCard(scan, callContext, initialScan);
    const discordPayload = buildScannerEmbed(scan, callContext, initialScan);
    expect(discordPayload).toEqual(renderScanCardDiscordEmbed(canonical));

    const discordContainer = buildScanCardContainer({
      payload: discordPayload,
      scan,
      callId: 42,
      theses,
    }).toJSON() as unknown as Record<string, unknown>;

    const discordPlain = stripDiscordMarkup(
      extractDiscordContainerTextBlocks(discordContainer).join("\n\n"),
    );

    const telegramHtml = renderScanCardTelegramHtml(canonical, { theses });
    const telegramPlain = stripTelegramMarkup(telegramHtml);

    // Header separates warning and mint cleanly on both platforms (Discord uses \n\n in description).
    expect(discordPlain.replace(/\n{2,}/g, "\n")).toBe(
      telegramPlain.replace(/\n{2,}/g, "\n"),
    );

    // Key elements present identically on both.
    for (const expected of [
      "🆕 💊 BONK - $BONK",
      "⚠️ Solana Tracker partial snapshot.",
      scan.mint,
      "Market",
      "⏳ 91% @ Pump",
      "💎 FDV: $2.5M ➡️ $4.1M [12m]",
      "📊 Vol: $51.0M · Age:",
      "🚀 5M: $10.0K · +1.2% · B 40 / S 18",
      "Holders",
      "👥 TH: 3.2 · 3.0 · 2.6 · 2.5 · 2.4 [19.0%]",
      "🤝 Total: 201 · avg 24w top-wallet age",
      "Risk",
      "🛡 LOW · Score 12",
      "📦 Bundlers: 3 · 4.3% → 2.1%",
      "🎯 Snipers: 4 · 0.031% · conf 88",
      "🌱 Fresh: 5 · 4% · initial 14%",
      "🧬 Insiders: 2 · 1.2%",
      "🧑‍💻 DEV: 0%",
      "🎯 1 dumped / 1 holding · 📦 1 dumped / 0 holding",
      "💰 Tax: buy 3% · sell 3% · 💸 Fee: 6.3%",
      `👤 Deployer: DezX…B263<https://solscan.io/account/${scan.mint}> · 💎 DexScreener paid`,
      "Links",
      "📈 Chart: DEX<https://dexscreener.com/solana/bonk> · Photon<https://photon-sol.tinyastro.io/en/lp/bonk>",
      "🧰 More: Birdeye<https://birdeye.so/token/bonk> · Solscan<https://solscan.io/token/bonk> · RugCheck<https://rugcheck.xyz/tokens/bonk> · Pump.fun<https://pump.fun/coin/bonk> · Web<https://bonk.example/> · X<https://x.com/bonk> · Telegram<https://t.me/bonk>",
      "🏆 @laoyski called at $42.5K · 36m · Current 1.50x · Peak 2.00x",
      "📝 Thesis · Alice (@alice)",
      "Strong holder distribution & clean deployer.",
    ]) {
      expect(discordPlain).toContain(expected);
      expect(telegramPlain).toContain(expected);
    }

    // Deployer address links directly to Solscan on both Discord and Telegram.
    expect(discordPayload.fields.map((f) => f.value).join("\n")).toContain(
      `[\`DezX…B263\`](https://solscan.io/account/${scan.mint})`,
    );
    expect(telegramHtml).toContain(
      `<a href="https://solscan.io/account/${scan.mint}"><code>DezX…B263</code></a>`,
    );

    // Action button order is driven by SCAN_CARD_ACTIONS on both platforms.
    const expectedButtons = SCAN_CARD_ACTIONS.map(
      (action) => `${action.emoji} ${action.label}`,
    );
    expect(extractDiscordButtonLabels(discordContainer)).toEqual(expectedButtons);
  });

  it("replaces theses identically on Discord containers and Telegram HTML", () => {
    const scan = makeFullScan({ analyticsWarning: null });
    const canonical = buildCanonicalScanCard(scan);
    const initialTheses = buildScanCardThesisBlocks(
      [
        {
          submitterDisplayName: "Alice",
          submitterUsername: "alice",
          thesis: "First thesis",
        },
      ],
      0,
    );
    const updatedTheses = buildScanCardThesisBlocks(
      [
        {
          submitterDisplayName: "Alice",
          submitterUsername: "alice",
          thesis: "Updated thesis",
        },
        {
          submitterDisplayName: "Bob",
          submitterUsername: "bob",
          thesis: "Second caller thesis",
        },
      ],
      0,
    );

    const discordInitial = buildScanCardContainer({
      payload: renderScanCardDiscordEmbed(canonical),
      scan,
      callId: 7,
      theses: initialTheses,
    }).toJSON();
    const discordUpdated = withThesesOnContainer(
      discordInitial,
      updatedTheses,
    ).toJSON() as unknown as Record<string, unknown>;
    const discordText = stripDiscordMarkup(
      extractDiscordContainerTextBlocks(discordUpdated).join("\n\n"),
    );

    const telegramInitial = renderScanCardTelegramHtml(canonical, {
      theses: initialTheses,
    });
    const telegramUpdated = withThesesOnTelegramScanHtml(
      telegramInitial,
      updatedTheses,
    );
    const telegramText = stripTelegramMarkup(telegramUpdated);

    expect(discordText.replace(/\n{2,}/g, "\n")).toBe(
      telegramText.replace(/\n{2,}/g, "\n"),
    );
    expect(telegramText).not.toContain("First thesis");
    expect(telegramText).toContain("Updated thesis");
    expect(telegramText).toContain("Second caller thesis");
  });
});
