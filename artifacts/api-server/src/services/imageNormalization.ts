import sharp from "sharp";

export const MAX_NORMALIZED_IMAGE_INPUT_BYTES = 2_000_000;
export const MAX_NORMALIZED_IMAGE_OUTPUT_BYTES = 2_000_000;

const supportedImageContentTypes = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const contentTypeFormats = new Map([
  ["image/avif", "heif"],
  ["image/gif", "gif"],
  ["image/jpeg", "jpeg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

export async function normalizeImageToPng(
  input: Buffer,
  contentType: string,
  maxInputBytes = MAX_NORMALIZED_IMAGE_INPUT_BYTES,
  maxOutputBytes = MAX_NORMALIZED_IMAGE_OUTPUT_BYTES,
): Promise<Buffer | null> {
  const normalizedContentType = contentType.split(";")[0]?.trim().toLowerCase();
  if (
    input.length === 0 ||
    input.length > maxInputBytes ||
    !normalizedContentType ||
    !supportedImageContentTypes.has(normalizedContentType)
  ) {
    return null;
  }

  try {
    const image = sharp(input, {
      failOn: "warning",
      limitInputPixels: 16_000_000,
      animated: false,
    });
    const metadata = await image.metadata();
    if (
      !metadata.format ||
      contentTypeFormats.get(normalizedContentType) !== metadata.format
    ) {
      return null;
    }
    const png = await image
      .rotate()
      .resize({
        width: 512,
        height: 512,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer();
    return png.length > 0 && png.length <= maxOutputBytes ? png : null;
  } catch {
    return null;
  }
}
