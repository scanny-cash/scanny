import { describe, expect, it } from "vitest";
import { formatManualPayoutCardMessage } from "../services/manualPayoutCardNotifications";

describe("manual payment card message", () => {
  it("includes the normal payout confirmation and amount", () => {
    expect(
      formatManualPayoutCardMessage("@caller", 1250),
    ).toBe(
      "🎉 Congratulations @caller! Your payment of $1,250.00 has been sent. Your earnings card is attached.",
    );
  });
});
