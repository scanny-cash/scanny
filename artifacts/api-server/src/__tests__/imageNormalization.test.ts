import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { normalizeImageToPng } from "../services/imageNormalization";

describe("image normalization", () => {
  it.each([
    ["jpeg", "image/jpeg"],
    ["png", "image/png"],
    ["webp", "image/webp"],
    ["gif", "image/gif"],
    ["avif", "image/avif"],
  ] as const)(
    "converts %s images to renderer-safe PNG data",
    async (format, contentType) => {
      const sourceImage = sharp({
        create: {
          width: 8,
          height: 8,
          channels: 3,
          background: "#32a852",
        },
      });
      const input = await sourceImage[format]().toBuffer();
      const png = await normalizeImageToPng(input, contentType);

      expect(png?.subarray(0, 8)).toEqual(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      );
    },
  );

  it("rejects unsupported, mismatched, corrupt, and oversized images", async () => {
    const png = await sharp({
      create: {
        width: 4,
        height: 4,
        channels: 3,
        background: "#2457c5",
      },
    })
      .png()
      .toBuffer();

    await expect(normalizeImageToPng(png, "text/html")).resolves.toBeNull();
    await expect(normalizeImageToPng(png, "image/webp")).resolves.toBeNull();
    await expect(
      normalizeImageToPng(Buffer.from("bad image"), "image/png"),
    ).resolves.toBeNull();
    await expect(
      normalizeImageToPng(png, "image/png", png.length - 1),
    ).resolves.toBeNull();
  });
});
