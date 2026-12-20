import { describe, expect, it } from "vitest";
import {
  createEarningsShareUrl,
  formatEarningsShareText,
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
    ["Discord", "I just earned $1,250.00 calling coins on Discord via @ScannyBot!"],
    ["Telegram", "I just earned $1,250.00 calling coins on Telegram via @ScannyBot!"],
  ] as const)("creates a share draft for %s payouts", (platform, expectedText) => {
    const previewUrl = "https://scanny.example/api/share/earnings/signed-token";
    const shareUrl = createEarningsShareUrl(1250, platform, previewUrl);

    expect(formatEarningsShareText(1250, platform)).toBe(expectedText);
    const intent = new URL(shareUrl);
    expect(intent.origin + intent.pathname).toBe("https://x.com/intent/tweet");
    expect(intent.searchParams.get("text")).toBe(expectedText);
    expect(intent.searchParams.get("url")).toBe(previewUrl);
  });
});
