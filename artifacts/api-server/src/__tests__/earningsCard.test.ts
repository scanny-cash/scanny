import { describe, expect, it } from "vitest";
import { generateEarningsCardImage } from "../services/pnlCard";

describe("earnings PnL card", () => {
  it("renders an individual payout card as PNG", async () => {
    const image = await generateEarningsCardImage({
      amountUsd: 1234.56,
      paidAt: "2026-12-19T20:00:00.000Z",
    });

    expect(image.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  });

  it("renders a lifetime total card and rejects invalid amounts", async () => {
    const totalImage = await generateEarningsCardImage({
      amountUsd: 9876.54,
      isTotal: true,
    });
    expect(totalImage.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );

    await expect(
      generateEarningsCardImage({ amountUsd: -10, isTotal: true }),
    ).rejects.toThrow("finite, non-negative");
  });

  it("renders an earnings card with the recipient initial instead of a photo", async () => {
    const card = await generateEarningsCardImage({
      amountUsd: 25,
      recipientName: "Alice",
    });

    expect(card.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  });
});
