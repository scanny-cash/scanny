import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  generateEarningsCardImage,
  generatePnlCardImage,
} from "../services/pnlCard";
import { generateMonetizationCardImage } from "../services/monetizationCard";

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

  it("renders an earnings card without a recipient badge", async () => {
    const card = await generateEarningsCardImage({
      amountUsd: 25,
    });

    expect(card.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  });

  it("renders 50-frame 20fps animated WebP (Discord/web) and GIF (Telegram) cards", async () => {
    const samplePnl = {
      tokenSymbol: "BONK",
      tokenName: "Bonk",
      peakMultiplier: "3.4",
      entryMarketCap: "$100K",
      currentMarketCap: "$210K",
      peakMarketCap: "$340K",
      trackingLabel: "Called",
      callAge: "12m",
      caller: "@caller",
      referralCode: "caller",
    };

    const [pnlWebp, earningsWebp, monetizedWebp, pnlGif] = await Promise.all([
      generatePnlCardImage(samplePnl, { format: "webp" }),
      generateEarningsCardImage(
        { amountUsd: 500, paidAt: "2026-12-19T20:00:00.000Z" },
        { format: "webp" },
      ),
      generateMonetizationCardImage({ recipientName: "Caller" }, { format: "webp" }),
      generatePnlCardImage(samplePnl, { format: "gif" }),
    ]);

    for (const webp of [pnlWebp, earningsWebp, monetizedWebp]) {
      expect(webp.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(webp.subarray(8, 12).toString("ascii")).toBe("WEBP");
      const meta = await sharp(webp, { animated: true }).metadata();
      expect(meta.width).toBe(800);
      expect(meta.pageHeight).toBe(450);
      expect(meta.pages).toBe(50);
      expect(meta.loop).toBe(0);
    }

    expect(pnlGif.subarray(0, 6).toString("ascii")).toBe("GIF89a");
    const gifMeta = await sharp(pnlGif, { animated: true }).metadata();
    expect(gifMeta.width).toBe(800);
    expect(gifMeta.pageHeight).toBe(450);
    expect(gifMeta.pages).toBe(50);
    expect(gifMeta.loop).toBe(0);
  }, 20_000);
});
