import { describe, expect, it } from "vitest";
import sharp from "sharp";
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

  it("shows recipient initials without a photo and the supplied photo when available", async () => {
    const avatar = await sharp({
      create: {
        width: 24,
        height: 24,
        channels: 3,
        background: "#f04444",
      },
    })
      .png()
      .toBuffer();
    const fallbackCard = await generateEarningsCardImage({
      amountUsd: 25,
      recipientName: "Alice",
    });
    const photoCard = await generateEarningsCardImage({
      amountUsd: 25,
      recipientName: "Alice",
      recipientAvatarDataUri: `data:image/png;base64,${avatar.toString("base64")}`,
    });

    expect(fallbackCard.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    expect(photoCard).not.toEqual(fallbackCard);
  });
});
