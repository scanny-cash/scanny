import { describe, expect, it } from "vitest";
import {
  createXIntentUrl,
  createEarningsShareUrl,
  formatEarningsShareText,
  formatPnlShareText,
} from "../services/earningsCardShare";
import { formatManualPayoutCardMessage } from "../services/manualPayoutCardNotifications";

describe("manual payment card message", () => {
  it("includes the normal payout confirmation and amount", () => {
    expect(
      formatManualPayoutCardMessage("@caller", 1250),
    ).toBe(
      "🎉 Congratulations @caller! Your payment of $1,250.00 has been sent. Your earnings card is attached.",
    );
  });

  it("explains the X image preview when sharing is configured", () => {
    expect(formatManualPayoutCardMessage("@caller", 50, true)).toContain(
      "Share on X opens an editable post with a preview link to this card.",
    );
  });

  it.each([
    ["Discord", "I just earned $1,250.00 calling coins on Discord via @scannycash!"],
    ["Telegram", "I just earned $1,250.00 calling coins on Telegram via @scannycash!"],
  ] as const)("creates a share draft for %s payouts", (platform, expectedText) => {
    const previewUrl = "https://scanny.example/api/share/earnings/signed-token";
    const shareUrl = createEarningsShareUrl(1250, platform, previewUrl);

    expect(formatEarningsShareText(1250, platform)).toBe(expectedText);
    const intent = new URL(shareUrl);
    expect(intent.origin + intent.pathname).toBe("https://x.com/intent/tweet");
    expect(intent.searchParams.get("text")).toBe(expectedText);
    expect(intent.searchParams.get("url")).toBe(previewUrl);
  });

  it("creates a concise PnL draft without adding an image URL", () => {
    const text = formatPnlShareText({
      symbol: "BONK",
      action: "called",
      entryMarketCap: "$3.80M",
      currentMarketCap: "$5.00M",
      currentMultiplier: 1.32,
      returnPct: "+31.6%",
    });
    const intent = new URL(createXIntentUrl(text));

    expect(text).toBe(
      "I just called $BONK at $3.80M MC. Now $5.00M MC (1.32x from entry, +31.6%).",
    );
    expect(intent.searchParams.get("text")).toBe(text);
    expect(intent.searchParams.has("url")).toBe(false);
  });

  it.each(["Discord", "Telegram"] as const)(
    "supports an explicitly text-only %s draft when no preview is passed",
    (platform) => {
      const intent = new URL(createEarningsShareUrl(50, platform));
      expect([...intent.searchParams.keys()]).toEqual(["text"]);
      expect(intent.searchParams.get("text")).toBe(
        `I just earned $50.00 calling coins on ${platform} via @scannycash!`,
      );
      expect(intent.toString()).not.toContain("scannycards.fun");
    },
  );

  it("sanitizes the ticker before putting it in an X draft", () => {
    expect(
      formatPnlShareText({
        symbol: "BONK <b>",
        action: "scanned",
        entryMarketCap: "$3.80M",
        currentMarketCap: "$5.00M",
        currentMultiplier: 1.32,
        returnPct: "+31.6%",
      }),
    ).toContain("$BONKb at");
  });
});
