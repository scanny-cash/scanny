import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import {
  createTelegramScanThumbnail,
  deliverTelegramScanResult,
  formatTelegramScanResult,
  isGroupPayoutWalletCommand,
  normalizeTelegramCommand,
  routePrivateTelegramWalletReply,
} from "../services/telegramBot";
import type { LiveTokenAnalytics } from "../services/solanaScanner";

function makeScan(overrides: Partial<LiveTokenAnalytics> = {}): LiveTokenAnalytics {
  return {
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    symbol: "BONK",
    name: "Bonk",
    pairAddress: null,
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
      pumpCurvePct: 48,
      holderCount: 222,
      topHolderPercentages: [3.3, 3.2, 2.1],
      averageTopHolderAgeWeeks: 12,
      snipers: { count: 2, percentage: 1.5 },
      bundlers: { count: 2, percentage: 5.9, initialPercentage: null },
      insiders: { count: 1, percentage: 0.5 },
      freshWallets: { count: 6, percentage: 14, initialPercentage: null },
      devPercentage: 0,
    },
    analyticsWarning: null,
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
    },
    dataSources: ["dexscreener"],
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("Telegram scan formatting", () => {
  it("builds a compact, HTML-formatted scan with an image and useful links", () => {
    const result = formatTelegramScanResult(
      makeScan(),
      "🏆 @caller called at $3.8M",
    );

    expect(result.text).toContain("<b>🆕 Bonk ($BONK)</b>");
    expect(result.text).toContain("🧪 Pump @ 48%");
    expect(result.text).toContain("👁 222 holders");
    expect(result.text).toContain("Vol 24h:");
    expect(result.text).toContain("Top 10:");
    expect(result.text).toContain("<code>DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263</code>");
    expect(result.text).toContain("🔥 @caller called at $3.8M");
    expect(result.imageUrl).toBe("https://image.solanatracker.io/token.png");
    expect(result.replyMarkup.inline_keyboard[0]).toEqual([
      { text: "📈 Chart", url: "https://dexscreener.com/solana/bonk" },
      { text: "🧪 Pump.fun", url: "https://pump.fun/coin/bonk" },
    ]);
  });

  it("escapes token text and omits unsafe social and image URLs", () => {
    const scan = makeScan({
      name: "<script>token</script>",
      imageUrl: "javascript:alert(1)",
      links: {
        dexscreener: "https://dexscreener.com/solana/bonk",
        birdeye: "https://birdeye.so/token/bonk",
        solscan: "https://solscan.io/token/bonk",
        rugcheck: "https://rugcheck.xyz/tokens/bonk",
        pumpfun: "https://pump.fun/coin/bonk",
        photon: "https://photon-sol.tinyastro.io/en/lp/bonk",
        website: "javascript:alert(1)",
      },
    });
    const result = formatTelegramScanResult(scan);

    expect(result.text).toContain("&lt;script&gt;token&lt;/script&gt;");
    expect(result.text).not.toContain("javascript:");
    expect(result.imageUrl).toBeNull();
  });

  it("adds an icon-only undo action to tracked scans", () => {
    const result = formatTelegramScanResult(makeScan(), undefined, {
      scanId: 25,
      callId: 42,
    });

    expect(result.replyMarkup.inline_keyboard[2]).toEqual([
      { text: "❌", callback_data: "dismiss:25:42" },
    ]);
  });
});

describe("Telegram payout wallet privacy", () => {
  it("requires Telegram payout wallet commands to be sent in a private chat", () => {
    expect(isGroupPayoutWalletCommand("/wallet", "group")).toBe(true);
    expect(isGroupPayoutWalletCommand("/wallet", "supergroup")).toBe(true);
    expect(isGroupPayoutWalletCommand("/wallet", "private")).toBe(false);
    expect(isGroupPayoutWalletCommand("/scan", "group")).toBe(false);
  });

  it("routes a raw Solana address to wallet setup only in private chats", () => {
    const wallet = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    expect(routePrivateTelegramWalletReply(wallet, "private")).toBe(
      `/wallet ${wallet}`,
    );
    expect(routePrivateTelegramWalletReply(wallet, "group")).toBe(wallet);
    expect(routePrivateTelegramWalletReply(`/scan ${wallet}`, "private")).toBe(
      `/scan ${wallet}`,
    );
  });
});

describe("Telegram scan delivery", () => {
  it("shrinks coin profile photos to compact square thumbnails", async () => {
    const source = await sharp({
      create: {
        width: 512,
        height: 384,
        channels: 3,
        background: "#4d86c6",
      },
    })
      .png()
      .toBuffer();

    const thumbnail = await createTelegramScanThumbnail(source);
    const metadata = await sharp(thumbnail).metadata();

    expect(metadata.width).toBe(128);
    expect(metadata.height).toBe(128);
  });

  it("sends the normalized photo and caption as a reply with its controls", async () => {
    const scanMessage = formatTelegramScanResult(makeScan(), undefined, {
      scanId: 25,
      callId: 42,
    });
    const sendPhoto = vi.fn(async () => {});
    const sendText = vi.fn(async () => {});

    await deliverTelegramScanResult(
      scanMessage,
      713,
      sendPhoto,
      sendText,
    );

    expect(sendPhoto).toHaveBeenCalledWith(
      "https://image.solanatracker.io/token.png",
      scanMessage.text,
      scanMessage.replyMarkup,
      713,
    );
    expect(sendText).not.toHaveBeenCalled();
    expect(scanMessage.replyMarkup.inline_keyboard[2]).toEqual([
      { text: "❌", callback_data: "dismiss:25:42" },
    ]);
  });

  it("replies with scan text and keeps buttons when Telegram rejects the photo", async () => {
    const scanMessage = formatTelegramScanResult(makeScan(), undefined, {
      scanId: 25,
      callId: 42,
    });
    const sendPhoto = vi.fn(async () => {
      throw new Error("Telegram rejected the photo");
    });
    const sendText = vi.fn(async () => {});

    await deliverTelegramScanResult(
      scanMessage,
      714,
      sendPhoto,
      sendText,
    );

    expect(sendText).toHaveBeenCalledWith(
      scanMessage.text,
      scanMessage.replyMarkup,
      714,
    );
    expect(scanMessage.replyMarkup.inline_keyboard[2]).toEqual([
      { text: "❌", callback_data: "dismiss:25:42" },
    ]);
  });

  it("replies with text when a safe profile image is unavailable", async () => {
    const scanMessage = formatTelegramScanResult(
      makeScan({ imageUrl: "https://untrusted.example/token.png" }),
    );
    const sendPhoto = vi.fn(async () => {});
    const sendText = vi.fn(async () => {});

    await deliverTelegramScanResult(scanMessage, 715, sendPhoto, sendText);

    expect(scanMessage.imageUrl).toBeNull();
    expect(sendPhoto).not.toHaveBeenCalled();
    expect(sendText).toHaveBeenCalledWith(
      scanMessage.text,
      scanMessage.replyMarkup,
      715,
    );
  });
});

describe("Telegram command normalization", () => {
  it.each(["/scan", "/call"] as const)(
    "normalizes %s while retaining its contract address",
    (command) => {
      const contract = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

      expect(normalizeTelegramCommand(`${command}@scannerbot ${contract}`)).toBe(
        `${command} ${contract}`,
      );
      expect(routePrivateTelegramWalletReply(`${command} ${contract}`, "group"))
        .toBe(`${command} ${contract}`);
    },
  );
});
