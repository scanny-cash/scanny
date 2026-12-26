import { describe, expect, it, vi } from "vitest";
import {
  createPnlShareMarkup,
  deliverTelegramScanResult,
  deliverPrivateCallStatus,
  formatTelegramResult,
  formatTelegramScanResult,
  handleTelegramCallbackQuery,
  isGroupPayoutWalletCommand,
  normalizeTelegramCommand,
  routePrivateTelegramWalletReply,
} from "../services/telegramBot";
import {
  SCAN_ACTION_LABELS,
  SCANNY_HELP_DESCRIPTION,
  SCANNY_HELP_TITLE,
} from "../services/botPresentation";
import type { LiveTokenAnalytics } from "../services/solanaScanner";
import * as solanaScanner from "../services/solanaScanner";

const query = vi.hoisted(() => vi.fn(async (_sql: string) => ({ rows: [] })));
vi.mock("@workspace/db", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return { db: drizzle(query) };
});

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
      chart: "https://www.geckoterminal.com/solana/tokens/bonk",
      birdeye: "https://birdeye.so/token/bonk",
      solscan: "https://solscan.io/token/bonk",
      rugcheck: "https://rugcheck.xyz/tokens/bonk",
      pumpfun: "https://pump.fun/coin/bonk",
      photon: "https://photon-sol.tinyastro.io/en/lp/bonk",
      website: "https://bonk.example",
      twitter: "https://x.com/bonk",
    },
    dataSources: ["geckoterminal"],
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("Telegram card attribution", () => {
  it("refreshes a stale card without starting a new history for its viewer", async () => {
    const scan = makeScan();
    const request = vi.fn(async () => Response.json({ ok: true, result: { message_id: 2 } }));
    vi.stubGlobal("fetch", request);
    const live = vi.spyOn(solanaScanner, "scanSolanaTokenLive").mockResolvedValue(scan);
    try {
      await handleTelegramCallbackQuery("offline", {
        id: "refresh",
        from: { id: 23, first_name: "Viewer" },
        message: { chat: { id: -42, type: "group" }, message_id: 1 },
        data: `refresh:${scan.mint}`,
      });
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining("/sendMessage"),
        expect.objectContaining({ body: expect.stringContaining(`thesis:m:${scan.mint}`) }),
      );
      expect(query.mock.calls.some(([sql]) => /^(insert|update|delete)/i.test(sql))).toBe(false);
    } finally {
      live.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe("Telegram scan formatting", () => {
  it("builds a compact, HTML-formatted scan matching Discord 1:1", () => {
    const result = formatTelegramScanResult(
      makeScan(),
      "🏆 @caller called at $3.8M",
    );

    expect(result.text).toContain("🆕 💊 <b>BONK - $BONK</b>");
    expect(result.text).toContain("🛡 <b>LOW · Score 12</b>");
    expect(result.text).toContain("⏳ <b>48%</b> @ Pump");
    expect(result.text).toContain("🤝 Total: <b>222</b>");
    expect(result.text).toContain("avg <b>12w</b> top-wallet age");
    expect(result.text).toContain("🎯 Snipers:");
    expect(result.text).toContain("🧬 Insiders:");
    expect(result.text).toContain("🚀 5M:");
    expect(result.text).toContain("B 40 / S 18");
    expect(result.text).toContain("👥 TH:");
    expect(result.text).toContain("[<b>19.0%</b>]");
    expect(result.text).toContain("📈 Chart:");
    expect(result.text).toContain("🧰 More:");
    expect(result.text).toContain(
      '<a href="https://www.geckoterminal.com/solana/tokens/bonk">DEX</a>',
    );
    expect(result.text).toContain(
      '<a href="https://photon-sol.tinyastro.io/en/lp/bonk">Photon</a>',
    );
    expect(result.text).toContain(
      "<code>DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263</code>",
    );
    expect(result.text).toContain("🏆 @caller called at $3.8M");
    expect(result.imageUrl).toBe("https://image.solanatracker.io/token.png");
    expect(result.replyMarkup.inline_keyboard).toEqual([
      [
        {
          text: "📋 Copy CA",
          copy_text: { text: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
        },
        {
          text: "♻️ Refresh",
          callback_data: "refresh:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        },
        {
          text: "📝 Add thesis",
          callback_data: "thesis:m:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        },
      ],
      [
        {
          text: "📈 PnL card",
          callback_data: "pnl:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        },
        {
          text: "✖️ Close",
          callback_data: "close:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        },
      ],
    ]);
  });

  it("escapes token text and omits unsafe social and image URLs", () => {
    const scan = makeScan({
      name: "<script>token</script>",
      symbol: "BAD",
      imageUrl: "javascript:alert(1)",
      links: {
        chart: "https://www.geckoterminal.com/solana/tokens/bonk",
        birdeye: "https://birdeye.so/token/bonk",
        solscan: "https://solscan.io/token/bonk",
        rugcheck: "https://rugcheck.xyz/tokens/bonk",
        pumpfun: "https://pump.fun/coin/bonk",
        photon: "https://photon-sol.tinyastro.io/en/lp/bonk",
        website: "javascript:alert(1)",
      },
    });
    const result = formatTelegramScanResult(scan);

    expect(result.text).toContain("&lt;SCRIPT&gt;TOKEN&lt;/SCRIPT&gt;");
    expect(result.text).not.toContain("javascript:");
    expect(result.imageUrl).toBeNull();
  });

  it("binds call thesis callback and mirrors Discord action row order", () => {
    const result = formatTelegramScanResult(makeScan(), undefined, {
      scanId: 25,
      callId: 42,
    });

    expect(result.replyMarkup.inline_keyboard).toEqual([
      [
        {
          text: "📋 Copy CA",
          copy_text: { text: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
        },
        {
          text: "♻️ Refresh",
          callback_data: "refresh:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        },
        { text: "📝 Add thesis", callback_data: "thesis:c:42" },
      ],
      [
        {
          text: "📈 PnL card",
          callback_data: "pnl:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        },
        {
          text: "✖️ Close",
          callback_data: "close:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        },
      ],
    ]);
  });
});

describe("Telegram help and status formatting", () => {
  it("renders Scanny help sections that match Discord command coverage", () => {
    const text = formatTelegramResult({
      command: "help",
      embed: {
        title: "ignored old title",
        url: "",
        description: "ignored",
        fields: [{ name: "Old", value: "should not appear" }],
        footerText: "",
      },
    });

    expect(text).toContain(`<b>${SCANNY_HELP_TITLE}</b>`);
    expect(text).toContain(SCANNY_HELP_DESCRIPTION);
    expect(text).toContain("<b>Scanning</b>");
    expect(text).toContain("<b>Caller tools</b>");
    expect(text).toContain("<b>Treasury</b>");
    expect(text).toContain("<b>Help</b>");
    expect(text).toContain("<code>/scan &lt;mint&gt;</code>");
    expect(text).toContain("<code>/pnl [mint]</code>");
    expect(text).toContain("<code>/status</code>");
    expect(text).toContain("<code>/callstatus</code>");
    expect(text).toContain("<code>/wallet [address]</code>");
    expect(text).toContain("<code>/treasury</code>");
    expect(text).toContain("<code>/help</code>");
    expect(text).toContain("<code>/commands</code>");
    expect(text.toLowerCase()).not.toContain("buy");
    expect(text).not.toContain("Old");
  });

  it("formats PnL and status embeds as HTML with Discord section hierarchy", () => {
    const pnl = formatTelegramResult({
      command: "pnl",
      embed: {
        title: "BONK — 2.50x peak",
        url: "https://www.geckoterminal.com/solana/tokens/bonk",
        description: "Tracked call at **$3.8M MC** · **12m ago** by @caller",
        fields: [
          { name: "Current return", value: "**2.10x** · **+110%**" },
          { name: "Mint", value: "`DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`" },
        ],
        footerText: "Live market cap refreshed",
      },
    });
    expect(pnl).toContain("<b>BONK — 2.50x peak</b>");
    expect(pnl).toContain("<b>$3.8M MC</b>");
    expect(pnl).toContain("<b>Current return</b>");
    expect(pnl).toContain("<code>DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263</code>");
    expect(pnl).toContain("https://www.geckoterminal.com/solana/tokens/bonk");

    const status = formatTelegramResult({
      command: "status",
      embed: {
        title: "Caller Status — Ada (@ada)",
        url: "",
        description: "Status: **CERTIFIED**",
        fields: [{ name: "Hit Rate", value: "**42%**" }],
        footerText: "Best ATH: 3.2x",
      },
    });
    expect(status).toContain("<b>Caller Status — Ada (@ada)</b>");
    expect(status).toContain("Status: <b>CERTIFIED</b>");
    expect(status).toContain("<b>Hit Rate</b>");
    expect(status).toContain("<b>42%</b>");
  });
});

describe("Telegram PnL share action", () => {
  it("adds only a Share on X inline button", () => {
    const url = "https://x.com/intent/tweet?text=sample";
    expect(createPnlShareMarkup(url)).toEqual({
      inline_keyboard: [[{ text: SCAN_ACTION_LABELS.shareOnX, url }]],
    });
    expect(createPnlShareMarkup()).toBeUndefined();
  });
});

describe("Telegram payout wallet privacy", () => {
  it("requires Telegram payout wallet commands to be sent in a private chat", () => {
    expect(isGroupPayoutWalletCommand("/wallet", "group")).toBe(true);
    expect(isGroupPayoutWalletCommand("/wallet", "supergroup")).toBe(true);
    expect(isGroupPayoutWalletCommand("/wallet", "private")).toBe(false);
    expect(isGroupPayoutWalletCommand("/scan", "group")).toBe(false);
  });

  it("keeps raw Solana addresses as token scans in both private chats and groups", () => {
    const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    expect(routePrivateTelegramWalletReply(mint, "private")).toBe(mint);
    expect(routePrivateTelegramWalletReply(mint, "group")).toBe(mint);
    expect(routePrivateTelegramWalletReply(`/wallet ${mint}`, "private")).toBe(
      `/wallet ${mint}`,
    );
    expect(routePrivateTelegramWalletReply(`/scan ${mint}`, "private")).toBe(
      `/scan ${mint}`,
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
    expect(scanMessage.replyMarkup.inline_keyboard).toEqual([
      [
        { text: "📋 Copy CA", copy_text: { text: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" } },
        { text: "♻️ Refresh", callback_data: "refresh:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
        { text: "📝 Add thesis", callback_data: "thesis:c:42" },
      ],
      [
        { text: "📈 PnL card", callback_data: "pnl:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
        { text: "✖️ Close", callback_data: "close:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
      ],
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
    expect(scanMessage.replyMarkup.inline_keyboard).toEqual([
      [
        { text: "📋 Copy CA", copy_text: { text: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" } },
        { text: "♻️ Refresh", callback_data: "refresh:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
        { text: "📝 Add thesis", callback_data: "thesis:c:42" },
      ],
      [
        { text: "📈 PnL card", callback_data: "pnl:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
        { text: "✖️ Close", callback_data: "close:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
      ],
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
  it.each(["/scan"] as const)(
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

describe("private call status delivery", () => {
  const message = { from: {id: 42, first_name: "Caller"}, chat: { id: -12, type: "supergroup" } };
  it("sends the group result only to the caller", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await deliverPrivateCallStatus(message, "private points", send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({chat_id:42, text:"private points"}));
  });
  it("does not fall back to posting points when the DM fails or the sender is unknown", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("DM blocked")).mockResolvedValue(undefined);
    await deliverPrivateCallStatus(message, "private points", send);
    await deliverPrivateCallStatus({chat:message.chat}, "private points", send);
    expect(send).toHaveBeenCalledTimes(3);
    for (const [payload] of send.mock.calls.slice(1)) {
      expect(payload.chat_id).toBe(-12);
      expect(payload.text).not.toContain("private points");
    }
  });
});
