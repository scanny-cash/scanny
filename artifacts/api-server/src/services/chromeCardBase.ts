import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { appAssetsDirectory } from "../lib/appAssets";

export const CHROME_CARD_WIDTH = 1200;
export const CHROME_CARD_HEIGHT = 675;
export const ANIMATED_CARD_WIDTH = 800;
export const ANIMATED_CARD_HEIGHT = 450;
// Keep all 50 frames at 50ms (20 FPS) for silky-smooth metallic shimmer.
const ANIMATED_FRAME_STEP = 1;
const ANIMATED_FRAME_DELAY_MS = 50;

const CHROME_BG_PATH = resolve(appAssetsDirectory, "callout-background.webp");
const POSES_DIR = resolve(appAssetsDirectory, "poses");

export type ChromePoseName = "neutral" | "win";
export type ChromeCardFormat = "png" | "gif" | "webp";

interface CachedPoseLayer {
  input: Buffer;
  left: number;
  top: number;
}

interface CachedAnimatedBaseStrip {
  rawStrip: Buffer;
  frameCount: number;
  delaysMs: number[];
}

let chromeBackgroundPngPromise: Promise<Buffer> | undefined;
let animatedBackgroundStripPromise: Promise<CachedAnimatedBaseStrip> | undefined;
const poseLayerCache = new Map<ChromePoseName, Promise<CachedPoseLayer>>();
const animatedPoseStripCache = new Map<
  ChromePoseName,
  Promise<CachedAnimatedBaseStrip>
>();

export function isGifBuffer(buffer: Buffer): boolean {
  if (buffer.length < 6) return false;
  const header = buffer.subarray(0, 6).toString("ascii");
  return header === "GIF89a" || header === "GIF87a";
}

export function isWebpBuffer(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  return (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  );
}

export function cardFileExtension(buffer: Buffer): "webp" | "gif" | "png" {
  if (isWebpBuffer(buffer)) return "webp";
  if (isGifBuffer(buffer)) return "gif";
  return "png";
}

/**
 * Extract and cache a crisp 1200x675 PNG frame from the animated brushed-chrome
 * callout-background.webp for static OG/Twitter card previews.
 */
export function getChromeBackgroundPng(): Promise<Buffer> {
  chromeBackgroundPngPromise ??= readFile(CHROME_BG_PATH).then(async (data) => {
    const meta = await sharp(data, { animated: true }).metadata();
    const pages = meta.pages ?? 1;
    const mid = Math.floor(pages / 2);
    return sharp(data, { animated: true, page: mid, pages: 1 })
      .resize(CHROME_CARD_WIDTH, CHROME_CARD_HEIGHT, { fit: "fill" })
      .ensureAlpha()
      .png()
      .toBuffer();
  });
  return chromeBackgroundPngPromise;
}

/**
 * Decode and cache all 50 frames of callout-background.webp as an 800x450 RGBA
 * vertical strip so live card compositing only overlays dynamic text once per request.
 */
function getAnimatedBackgroundStrip(): Promise<CachedAnimatedBaseStrip> {
  animatedBackgroundStripPromise ??= readFile(CHROME_BG_PATH).then(async (data) => {
    const meta = await sharp(data, { animated: true }).metadata();
    const totalPages = Math.max(1, meta.pages ?? 1);
    const frameIndices: number[] = [];
    for (let i = 0; i < totalPages; i += ANIMATED_FRAME_STEP) {
      frameIndices.push(i);
    }

    const frameBuffers = await Promise.all(
      frameIndices.map((page) =>
        sharp(data, { animated: true, page, pages: 1 })
          .resize(ANIMATED_CARD_WIDTH, ANIMATED_CARD_HEIGHT, { fit: "fill" })
          .ensureAlpha()
          .raw()
          .toBuffer(),
      ),
    );

    const delaysMs = frameIndices.map(() => ANIMATED_FRAME_DELAY_MS);

    return {
      rawStrip: Buffer.concat(frameBuffers),
      frameCount: frameIndices.length,
      delaysMs,
    };
  });
  return animatedBackgroundStripPromise;
}

/**
 * Trim, resize, and cache a transparent rainbow-shades Scanny mascot pose layer.
 */
export function getChromePoseLayer(pose: ChromePoseName): Promise<CachedPoseLayer> {
  let cached = poseLayerCache.get(pose);
  if (!cached) {
    cached = (async () => {
      const file = resolve(POSES_DIR, `${pose}.png`);
      const { data: raw, info } = await sharp(file)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      let minX = info.width;
      let minY = info.height;
      let maxX = 0;
      let maxY = 0;
      for (let y = 0; y < info.height; y += 1) {
        for (let x = 0; x < info.width; x += 1) {
          if (raw[(y * info.width + x) * 4 + 3]! >= 145) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      const pad = 10;
      minX = Math.max(0, minX - pad);
      minY = Math.max(0, minY - pad);
      maxX = Math.min(info.width - 1, maxX + pad);
      maxY = Math.min(info.height - 1, maxY + pad);

      const isWin = pose === "win";
      const maxW = isWin ? 520 : 460;
      const maxH = isWin ? 560 : 540;
      const centerX = isWin ? 300 : 268;
      const bottomY = 642;

      const layer = await sharp(file)
        .extract({
          left: minX,
          top: minY,
          width: maxX - minX + 1,
          height: maxY - minY + 1,
        })
        .resize(maxW, maxH, { fit: "inside" })
        .png()
        .toBuffer();

      const size = await sharp(layer).metadata();
      return {
        input: layer,
        left: Math.round(centerX - (size.width ?? 0) / 2),
        top: bottomY - (size.height ?? 0),
      };
    })();
    poseLayerCache.set(pose, cached);
  }
  return cached;
}

/**
 * Pre-composite the static rainbow-shades Scanny mascot pose onto every frame of
 * the 50-frame 800x450 animated chrome strip once per pose.
 */
function getAnimatedChromePoseStrip(
  pose: ChromePoseName,
): Promise<CachedAnimatedBaseStrip> {
  let cached = animatedPoseStripCache.get(pose);
  if (!cached) {
    cached = (async () => {
      const [base, poseLayer] = await Promise.all([
        getAnimatedBackgroundStrip(),
        getChromePoseLayer(pose),
      ]);
      const fullPoseFrame = await sharp({
        create: {
          width: CHROME_CARD_WIDTH,
          height: CHROME_CARD_HEIGHT,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .composite([
          { input: poseLayer.input, left: poseLayer.left, top: poseLayer.top },
        ])
        .png()
        .toBuffer();

      const scaledPoseFrame = await sharp(fullPoseFrame)
        .resize(ANIMATED_CARD_WIDTH, ANIMATED_CARD_HEIGHT, { fit: "fill" })
        .png()
        .toBuffer();

      const rawStrip = await sharp(base.rawStrip, {
        raw: {
          width: ANIMATED_CARD_WIDTH,
          height: ANIMATED_CARD_HEIGHT * base.frameCount,
          channels: 4,
          pageHeight: ANIMATED_CARD_HEIGHT,
        },
      })
        .composite([{ input: scaledPoseFrame, tile: true, left: 0, top: 0 }])
        .ensureAlpha()
        .raw()
        .toBuffer();

      return {
        rawStrip,
        frameCount: base.frameCount,
        delaysMs: base.delaysMs,
      };
    })();
    animatedPoseStripCache.set(pose, cached);
  }
  return cached;
}

export async function compositeChromeCardPng(
  pose: ChromePoseName,
  overlayPng: Buffer,
): Promise<Buffer> {
  const [bgPng, poseLayer] = await Promise.all([
    getChromeBackgroundPng(),
    getChromePoseLayer(pose),
  ]);
  return sharp(bgPng)
    .composite([
      { input: poseLayer.input, left: poseLayer.left, top: poseLayer.top },
      { input: overlayPng, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();
}

async function prepareAnimatedComposite(
  pose: ChromePoseName,
  overlayPng: Buffer,
) {
  const [poseStrip, scaledOverlay] = await Promise.all([
    getAnimatedChromePoseStrip(pose),
    sharp(overlayPng)
      .resize(ANIMATED_CARD_WIDTH, ANIMATED_CARD_HEIGHT, {
        fit: "fill",
        kernel: sharp.kernel.lanczos3,
      })
      .ensureAlpha()
      .png()
      .toBuffer(),
  ]);
  return { poseStrip, scaledOverlay };
}

/**
 * Composite onto all 50 frames at 20 FPS as a crisp ~240 KB animated WebP
 * (native inline autoplay on Discord + web browsers).
 */
export async function compositeChromeCardWebp(
  pose: ChromePoseName,
  overlayPng: Buffer,
): Promise<Buffer> {
  const { poseStrip, scaledOverlay } = await prepareAnimatedComposite(
    pose,
    overlayPng,
  );
  return sharp(poseStrip.rawStrip, {
    raw: {
      width: ANIMATED_CARD_WIDTH,
      height: ANIMATED_CARD_HEIGHT * poseStrip.frameCount,
      channels: 4,
      pageHeight: ANIMATED_CARD_HEIGHT,
    },
  })
    .composite([{ input: scaledOverlay, tile: true, left: 0, top: 0 }])
    .webp({
      quality: 78,
      effort: 2,
      loop: 0,
      delay: poseStrip.delaysMs,
    })
    .toBuffer();
}

/**
 * Composite onto all 50 frames at 20 FPS as an animated GIF for Telegram's
 * sendAnimation (which converts GIFs to smooth looping MP4 video server-side).
 */
export async function compositeChromeCardGif(
  pose: ChromePoseName,
  overlayPng: Buffer,
): Promise<Buffer> {
  const { poseStrip, scaledOverlay } = await prepareAnimatedComposite(
    pose,
    overlayPng,
  );
  return sharp(poseStrip.rawStrip, {
    raw: {
      width: ANIMATED_CARD_WIDTH,
      height: ANIMATED_CARD_HEIGHT * poseStrip.frameCount,
      channels: 4,
      pageHeight: ANIMATED_CARD_HEIGHT,
    },
  })
    .composite([{ input: scaledOverlay, tile: true, left: 0, top: 0 }])
    .gif({
      loop: 0,
      delay: poseStrip.delaysMs,
      effort: 2,
      colours: 160,
      dither: 0.3,
      interFrameMaxError: 4,
      interPaletteMaxError: 3,
    })
    .toBuffer();
}

export async function compositeChromeCard(
  pose: ChromePoseName,
  overlayPng: Buffer,
  format: ChromeCardFormat = "png",
): Promise<Buffer> {
  if (format === "webp") return compositeChromeCardWebp(pose, overlayPng);
  if (format === "gif") return compositeChromeCardGif(pose, overlayPng);
  return compositeChromeCardPng(pose, overlayPng);
}
