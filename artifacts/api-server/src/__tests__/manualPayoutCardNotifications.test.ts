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
      "🎉 Congratulations @caller! Your payment of $1,250.00 has been sent. Your earnings card is attached. To include it in your X post, attach this image to the draft opened by Share on X.",
    );
  });

  it.each([
    ["Discord", "I just earned $1,250.00 calling coins on Discord via @ScannyBot!"],
    ["Telegram", "I just earned $1,250.00 calling coins on Telegram via @ScannyBot!"],
  ] as const)("creates a share draft for %s payouts", (platform, expectedText) => {
    const shareUrl = createEarningsShareUrl(1250, platform);

    expect(formatEarningsShareText(1250, platform)).toBe(expectedText);
    expect(new URL(shareUrl).searchParams.get("text")).toBe(expectedText);
  });
});
