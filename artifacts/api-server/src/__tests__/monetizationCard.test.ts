import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { generateMonetizationCardImage } from "../services/monetizationCard";

describe("monetization welcome card", () => {
  it("renders the supplied background as a PNG card", async () => {
    const image = await generateMonetizationCardImage();
    expect(image.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    expect(image.readUInt32BE(16)).toBe(1200);
    expect(image.readUInt32BE(20)).toBe(675);
    expect(image.length).toBeGreaterThan(100_000);
  });

  it("keeps the shared welcome image independent of recipient names and photos", async () => {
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
    const fallbackCard = await generateMonetizationCardImage({
      recipientName: "Alice",
    });
    const photoCard = await generateMonetizationCardImage({
      recipientName: "Alice",
      recipientAvatarDataUri: `data:image/png;base64,${avatar.toString("base64")}`,
    });

    expect(fallbackCard.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    // The static welcome artwork is shared between the DM and group announcement.
    const anonymousCard = await generateMonetizationCardImage();
    expect(fallbackCard.equals(anonymousCard)).toBe(true);
    expect(photoCard.equals(anonymousCard)).toBe(true);
  });
});
