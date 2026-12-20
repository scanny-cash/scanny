import { describe, expect, it, vi } from "vitest";
import { buildPhanesDiscordScanCommand } from "../services/discordBot";
import {
  deliverTelegramScanResult,
  formatDiscordRelayPayload,
  formatTelegramRelayIdReply,
  formatTelegramScanResult,
  isTelegramRelayIdCommand,
  isGroupPayoutWalletCommand,
  isTelegramRelaySourceChat,
  normalizeTelegramCommand,
  parseTelegramRelayTargetChatId,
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
  it("requests a small full-quality coin image preview on the reply", async () => {
    const scanMessage = formatTelegramScanResult(makeScan(), undefined, {
      scanId: 25,
      callId: 42,
    });
    const sendText = vi.fn(async () => {});

    await deliverTelegramScanResult(scanMessage, 713, sendText);

    expect(sendText).toHaveBeenCalledExactlyOnceWith(
      scanMessage.text,
      scanMessage.replyMarkup,
      713,
      "https://image.solanatracker.io/token.png",
    );
    expect(scanMessage.replyMarkup.inline_keyboard[2]).toEqual([
      { text: "❌", callback_data: "dismiss:25:42" },
    ]);
  });

  it("falls back to a text-only reply if Telegram rejects the preview", async () => {
    const scanMessage = formatTelegramScanResult(makeScan(), undefined, {
      scanId: 25,
      callId: 42,
    });
    const sendText = vi.fn(async (_text, _markup, _replyId, previewUrl) => {
      if (previewUrl) {
      throw new Error("Telegram rejected the photo");
      }
    });

    await deliverTelegramScanResult(scanMessage, 714, sendText);

    expect(sendText).toHaveBeenNthCalledWith(
      1,
      scanMessage.text,
      scanMessage.replyMarkup,
      714,
      "https://image.solanatracker.io/token.png",
    );
    expect(sendText).toHaveBeenNthCalledWith(
      2,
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
    const sendText = vi.fn(async () => {});

    await deliverTelegramScanResult(scanMessage, 715, sendText);

    expect(scanMessage.imageUrl).toBeNull();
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

describe("Telegram relay test setup", () => {
  it("formats the Phanes Discord handoff as a scan command", () => {
    expect(buildPhanesDiscordScanCommand("HGB9ZmkrzbasajLaXjEbCYuAqemZbcifFXa8YYK5pump"))
      .toBe("/scan HGB9ZmkrzbasajLaXjEbCYuAqemZbcifFXa8YYK5pump");
  });

  it("parses safe Telegram chat IDs for runtime group validation", () => {
    expect(parseTelegramRelayTargetChatId("-1001234567890")).toBe(
      -1001234567890,
    );
    expect(parseTelegramRelayTargetChatId("5325149486")).toBe(5325149486);
    expect(parseTelegramRelayTargetChatId("0")).toBeNull();
    expect(parseTelegramRelayTargetChatId("not-a-chat-id")).toBeNull();
    expect(parseTelegramRelayTargetChatId(undefined)).toBeNull();
  });

  it("only relays messages from the configured Telegram source group", () => {
    expect(isTelegramRelaySourceChat(5580305742, "group", "5580305742")).toBe(
      true,
    );
    expect(
      isTelegramRelaySourceChat(5580305742, "supergroup", "5580305742"),
    ).toBe(true);
    expect(isTelegramRelaySourceChat(123456, "group", "5580305742")).toBe(
      false,
    );
    expect(
      isTelegramRelaySourceChat(5580305742, "private", "5580305742"),
    ).toBe(false);
  });

  it("returns chat and user IDs for one-time relay setup", () => {
    expect(formatTelegramRelayIdReply(-1001234567890, 54321)).toBe(
      "Chat ID: -1001234567890\nYour Telegram ID: 54321",
    );
    expect(isTelegramRelayIdCommand("/relayid@scannybot")).toBe(true);
  });

  it("formats a Phanes Discord reply for Telegram", () => {
    expect(
      formatDiscordRelayPayload({
        content: "Scan complete",
        embeds: [
          {
            title: "Token result",
            description: "Liquidity is healthy",
            fields: [{ name: "Market cap", value: "$125K" }],
            url: "https://example.com/token",
          },
        ],
        attachmentUrls: ["https://example.com/chart.png"],
      }),
    ).toBe(
      "Scan complete\n\nToken result\nLiquidity is healthy\nMarket cap\n$125K\nhttps://example.com/token\n\nhttps://example.com/chart.png",
    );
  });
});
