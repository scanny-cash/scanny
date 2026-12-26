import { describe, expect, it, vi } from "vitest";
import {
  buildMonetizedCallerWebhookPayload,
  buildMonetizedCallWebhookPayload,
  postMonetizedCallerWebhook,
  postMonetizedCallWebhook,
} from "../services/monetizationWebhook";

// Synthetic destination used only with an injected fetch mock.
const VALID_WEBHOOK = new URL(`/api/webhooks/${"0".repeat(18)}/${"fixture".repeat(4)}`,
  "https://discord.com").href;
const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

const SAMPLE_EVAL = {
  totalCallsCount: 12,
  positiveCallsCount: 9,
  hitRatePct: 75,
  aggregateReturnPct: 480,
  avgReturnPct: 40,
  avgMultiplier: 1.4,
  avgAthMultiplier: 2.35,
  bestAthMultiplier: 6.4,
  meetsCallCount: true,
  meetsHitRate: true,
  meetsAllAutomatedCriteria: true,
  failureReasons: [],
};

describe("team monetization Discord webhook", () => {
  it("builds a sanitized embed for a newly monetized caller", () => {
    const payload = buildMonetizedCallerWebhookPayload({
      caller: {
        id: 42,
        callerId: 7,
        discordUserId: "telegram:998877",
        username: "mossy@everyone",
        displayName: "Mossy <script>",
        guildId: "telegram:-10012345",
        payoutWallet: "5oNDL3swdJJF1g9DzJiZ4ynHXgszjAEpUkxVYejchzrY",
        certifiedBy: "system:auto-certify",
      },
      evaluation: SAMPLE_EVAL,
      trigger: "auto_certify",
    });

    expect(payload.allowed_mentions).toEqual({
      parse: [],
      users: [],
      roles: [],
      replied_user: false,
    });
    const embed = payload.embeds[0]!;
    expect(embed.title).toContain("Caller Monetized");
    expect(embed.title).not.toContain("<script>");
    const serialized = JSON.stringify(embed);
    expect(serialized).not.toContain("@everyone");
    expect(serialized).toContain("75.0%");
    expect(serialized).toContain("9/12 hits");
    expect(serialized).toContain("2.35× / 6.40×");
    expect(serialized).toContain("On file");
    expect(serialized).not.toContain("5oNDL3swdJJF1g9DzJiZ4ynHXgszjAEpUkxVYejchzrY");
  });

  it("builds a coin-pick embed for a certified caller call", () => {
    const payload = buildMonetizedCallWebhookPayload({
      callId: 108,
      isFirstCall: true,
      guildId: "123456789012345678",
      channelId: "987654321098765432",
      caller: {
        id: 42,
        discordUserId: "111222333444555666",
        username: "mossy",
        displayName: "Mossy",
        certificationStatus: "certified",
      },
      evaluation: SAMPLE_EVAL,
      scan: {
        mint: MINT,
        name: "Pocket Lobster",
        symbol: "PINCH",
        priceUsd: 0.00042,
        marketCapUsd: 42_600,
        liquidityUsd: 18_400,
        volume5mUsd: 6_500,
        volume24hUsd: 118_300,
        top10HolderPct: 21.4,
        riskLevel: "low",
        riskScore: 14,
        riskFlags: ["fresh_wallets"],
      },
    });

    const embed = payload.embeds[0]!;
    expect(embed.title).toContain("$PINCH");
    expect(embed.description).toContain(MINT);
    expect(embed.color).toBe(0x00e5ff);
    const serialized = JSON.stringify(embed);
    expect(serialized).toContain("$42.6K");
    expect(serialized).toContain("$18.4K");
    expect(serialized).toContain("75.0% · 12 calls");
    expect(serialized).toContain("geckoterminal.com/solana/tokens/");
    expect(serialized).toContain("axiom.trade/meme/");
    expect(serialized).toContain("photon-sol.tinyastro.io/en/lp/");
    expect(serialized).toContain("trojan.com/terminal?token=");
    expect(serialized).toContain("gmgn.ai/sol/token/");
    expect(serialized).toContain("Team Triage");
    expect(serialized).toContain("Hard Rejects");
  });

  it("skips non-certified callers and rejects invalid webhook URLs without leaking secrets", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    const warn = vi.fn();

    const skippedUnqualified = await postMonetizedCallWebhook(
      {
        callId: 1,
        isFirstCall: true,
        guildId: "123456789012345678",
        channelId: "987654321098765432",
        caller: {
          id: 1,
          discordUserId: "111222333444555666",
          username: "newbie",
          displayName: "Newbie",
          certificationStatus: "unqualified",
        },
        scan: {
          mint: MINT,
          name: "Token",
          symbol: "TOK",
          priceUsd: 1,
          marketCapUsd: 1000,
          liquidityUsd: 1000,
          volume5mUsd: 100,
          volume24hUsd: 1000,
          top10HolderPct: 10,
          riskLevel: "low",
          riskScore: 5,
          riskFlags: [],
        },
      },
      { url: VALID_WEBHOOK, fetch: mockFetch as never, warn },
    );
    expect(skippedUnqualified).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();

    const badUrl = "https://evil.example/api/webhooks/12345/secret-token-value";
    const rejected = await postMonetizedCallerWebhook(
      {
        caller: {
          id: 42,
          callerId: 7,
          discordUserId: "111222333444555666",
          username: "mossy",
          displayName: "Mossy",
          guildId: "123456789012345678",
          payoutWallet: null,
          certifiedBy: "system:auto-certify",
        },
      },
      { url: badUrl, fetch: mockFetch as never, warn },
    );
    expect(rejected).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).not.toContain("secret-token-value");
  });

  it("delivers valid webhooks with redirect=error", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    const sent = await postMonetizedCallerWebhook(
      {
        caller: {
          id: 42,
          callerId: 7,
          discordUserId: "111222333444555666",
          username: "mossy",
          displayName: "Mossy",
          guildId: "123456789012345678",
          payoutWallet: null,
          certifiedBy: "system:auto-certify",
        },
        evaluation: SAMPLE_EVAL,
      },
      { url: VALID_WEBHOOK, fetch: mockFetch as never },
    );
    expect(sent).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]![0]).toBe(VALID_WEBHOOK);
    expect(mockFetch.mock.calls[0]![1].redirect).toBe("error");
  });
});
