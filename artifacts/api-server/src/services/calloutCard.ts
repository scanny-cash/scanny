import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { appAssetsDirectory } from "../lib/appAssets";

/**
 * Chrome-plate callout / PnL card renderer, ported from Angus's standalone
 * Scanny-Card-Renderer-v2.4 (Desktop). Composits the animated chrome plate
 * background with a transparent mascot pose and Resvg lettering, then returns
 * a single 1200x675 PNG (the bot's established card size, 16:9).
 *
 * The standalone renderer relied on librsvg's system fontconfig for the
 * Barlow Condensed face (the Desktop README asked the user to install the
 * fonts). The bot cannot assume system fonts on Railway, so lettering is
 * rendered here with Resvg and explicit fontFiles, keeping the same SVG.
 */

const W = 1200;
const H = 675;

export const CALL_CARD_POSES = [
  "win",
  "loss",
  "neutral",
  "original-point",
  "sad-bag",
  "sad-wallet",
] as const;
export type CallCardPose = (typeof CALL_CARD_POSES)[number];

const LOSS_POSES: CallCardPose[] = ["sad-bag", "sad-wallet"];

const BACKGROUND_PATH = resolve(
  appAssetsDirectory,
  "callout-background.webp",
);
const POSES_DIR = resolve(appAssetsDirectory, "poses");
const BARLOW_FONT_FILES = [
  resolve(appAssetsDirectory, "fonts/BarlowCondensed_400Regular.ttf"),
  resolve(appAssetsDirectory, "fonts/BarlowCondensed_400Regular_Italic.ttf"),
  resolve(appAssetsDirectory, "fonts/BarlowCondensed_700Bold.ttf"),
  resolve(appAssetsDirectory, "fonts/BarlowCondensed_700Bold_Italic.ttf"),
];

export interface CalloutCardData {
  kind: "reward" | "pnl";
  /** Signed decimal string, up to two decimals. */
  amount: string;
  currency: "USD" | "CAD" | "USDC" | "SOL";
  /** UTC YYYY-MM-DD. */
  date: string;
  /** Zero to two printable strings, 42 chars each. */
  metadata?: string[];
  pose?: CallCardPose | "auto";
  demo: boolean;
  /** Required for real (non-demo) cards. */
  verifiedSettled?: boolean;
}

function validate(data: CalloutCardData): void {
  if (!data || typeof data !== "object") {
    throw new Error("A card JSON object is required.");
  }
  if (
    typeof data.amount !== "string" ||
    !/^[-+]?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(data.amount)
  ) {
    throw new Error("amount must be a signed decimal string with up to two decimals");
  }
  if (!/^(USD|CAD|USDC|SOL)$/.test(data.currency)) {
    throw new Error("Choose a supported currency");
  }
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(data.date) ||
    Number.isNaN(Date.parse(`${data.date}T00:00:00Z`)) ||
    new Date(`${data.date}T00:00:00Z`).toISOString().slice(0, 10) !== data.date
  ) {
    throw new Error("date must be a valid UTC YYYY-MM-DD");
  }
  if (!["pnl", "reward"].includes(data.kind)) {
    throw new Error("kind must be pnl or reward");
  }
  if (data.kind === "reward" && Number(data.amount) < 0) {
    throw new Error("A reward cannot be negative; use pnl for losses.");
  }
  if (data.demo !== true && data.demo !== false) {
    throw new Error("Explicit demo boolean is required.");
  }
  if (data.demo === false && data.verifiedSettled !== true) {
    throw new Error("Real cards require externally verified settled result.");
  }
  if (
    data.pose &&
    data.pose !== "auto" &&
    !CALL_CARD_POSES.includes(data.pose as CallCardPose)
  ) {
    throw new Error("Unsupported pose");
  }
  if (
    data.metadata &&
    (!Array.isArray(data.metadata) ||
      data.metadata.length > 2 ||
      data.metadata.some(
        (x) => typeof x !== "string" || x.length > 42 || /[^\x20-\x7E]/.test(x),
      ))
  ) {
    throw new Error("metadata must be up to two short printable strings");
  }
}

export function selectPose(data: CalloutCardData): CallCardPose {
  if (data.pose && data.pose !== "auto") {
    if (!CALL_CARD_POSES.includes(data.pose as CallCardPose)) {
      throw new Error("Unsupported pose");
    }
    return data.pose;
  }
  const n = Number(data.amount);
  if (n > 0) return "original-point";
  if (n === 0) return "neutral";
  // Stable per distinct result; retries of a card select the same pose.
  const key = JSON.stringify([
    data.kind,
    data.amount,
    data.currency,
    data.date,
    data.metadata || [],
  ]);
  const index = createHash("sha256").update(key).digest()[0]! % LOSS_POSES.length;
  return LOSS_POSES[index]!;
}

function safeXml(value: string): string {
  return value.replace(/[<>&"']/g, (c) => {
    switch (c) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case '"':
        return "&quot;";
      default:
        return "&apos;";
    }
  });
}

function buildLetteringSvg(data: CalloutCardData): string {
  const n = Number(data.amount);
  const tone = n > 0 ? "#64f69b" : n < 0 ? "#ff777c" : "#ecedf3";
  const symbol =
    data.currency === "SOL" ? "" : data.currency === "USDC" ? "$" : "$";
  const money =
    (n < 0 ? "−" : n > 0 ? "+" : "") +
    symbol +
    Math.abs(n).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const date = data.date;
  const fonts = "Barlow Condensed,DejaVu Sans,sans-serif";
  const fontSize =
    money.length > 13 ? 64 : money.length > 10 ? 83 : money.length > 8 ? 102 : 132;
  const top = data.kind === "reward" ? "CALLOUT REWARDS" : "REALIZED P&amp;L";
  const meta = (data.metadata || [])
    .map(
      (m, i) =>
        `<text x="636" y="${471 + 32 * i}" font-size="23" fill="#dce1ec" font-weight="400">${safeXml(m)}</text>`,
    )
    .join("");
  const currency = data.currency;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 1200 675">
 <defs><linearGradient id="metal" x2="0" y2="1"><stop stop-color="#fff"/><stop offset=".55" stop-color="#c9d0dc"/><stop offset=".72" stop-color="#f3f6ff"/><stop offset="1" stop-color="#acb6c9"/></linearGradient></defs>
 <g font-family="${fonts}" font-weight="700" stroke="#15191f" stroke-opacity=".82" stroke-width="1.8" paint-order="stroke fill" stroke-linejoin="round">
 <text x="635" y="118" font-size="49" fill="url(#metal)" font-style="italic" letter-spacing="3">SCANNY</text>
 <path d="M636 130 H899 l-15 6 H636Z" fill="#ff8a1b"/>
 <text x="636" y="183" font-size="29" letter-spacing="2.4" fill="#e7eaf3">${top}</text>
 <text x="636" y="219" font-size="22" fill="#c6cbd9" font-weight="400">${date} · UTC</text>
 <text x="625" y="361" font-size="${fontSize}" fill="${tone}" font-style="italic" stroke="#171e27" stroke-opacity=".8" stroke-width="1.6" paint-order="stroke fill">${safeXml(money)}</text>
 <text x="636" y="404" font-size="24" letter-spacing="2" fill="#c5cad8">${currency} ${data.kind === "reward" ? "REWARD" : "NET"}</text>
 <path d="M636 430 H1115" stroke="#cbd1e1" stroke-opacity=".34"/>
 ${meta}
 <text x="636" y="580" font-size="22" letter-spacing="1.4" fill="#fff">SOCIAL TRADING REWARDS</text>
 <text x="636" y="617" font-size="20" font-weight="400" fill="#e3e6ef">@scannycash ${data.demo ? "· DEMO DATA" : ""}</text>
 ${data.demo ? '<rect x="1011" y="77" width="113" height="37" rx="4" fill="#171a23" stroke="#cbd1dd"/><text x="1067" y="102" text-anchor="middle" font-size="19" fill="#ffc276">DEMO</text>' : ""}
 </g></svg>`;
}

async function renderLetteringPng(data: CalloutCardData): Promise<Buffer> {
  const svg = buildLetteringSvg(data);
  return new Resvg(svg, {
    fitTo: { mode: "width", value: W },
    font: {
      loadSystemFonts: true,
      fontFiles: BARLOW_FONT_FILES,
      defaultFontFamily: "Barlow Condensed",
    },
  }).render().asPng();
}

async function buildPoseLayer(
  pose: CallCardPose,
): Promise<{ input: Buffer; left: number; top: number }> {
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
  const layer = await sharp(file)
    .extract({
      left: minX,
      top: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    })
    .resize(530, 570, { fit: "inside" })
    .png()
    .toBuffer();
  const size = await sharp(layer).metadata();
  return {
    input: layer,
    left: Math.round(303 - (size.width ?? 0) / 2),
    top: 637 - (size.height ?? 0),
  };
}

async function backgroundFramePng(): Promise<Buffer> {
  const data = await readFile(BACKGROUND_PATH);
  if (data.length === 0) {
    throw new Error(`Card background is empty: ${BACKGROUND_PATH}`);
  }

  const meta = await sharp(data, { animated: true }).metadata();
  const pages = meta.pages ?? 1;
  const mid = Math.floor(pages / 2);
  return sharp(data, { animated: true, page: mid, pages: 1 })
    .resize(W, H, { fit: "fill" })
    .ensureAlpha()
    .png()
    .toBuffer();
}

/**
 * Render a chrome-plate callout/PnL card to a 1200x675 PNG. This is the
 * primary bot path: Discord/Telegram attachments and the share/OG image.
 */
export async function renderCalloutCardPng(
  data: CalloutCardData,
): Promise<Buffer> {
  validate(data);
  const pose = selectPose(data);
  const [bg, poseLayer, lettering] = await Promise.all([
    backgroundFramePng(),
    buildPoseLayer(pose),
    renderLetteringPng(data),
  ]);
  return sharp(bg)
    .composite([
      { input: poseLayer.input, left: poseLayer.left, top: poseLayer.top },
      { input: lettering, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();
}
