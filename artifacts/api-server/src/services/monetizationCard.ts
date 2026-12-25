import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { appAssetsDirectory } from "../lib/appAssets";
import type { ChromeCardFormat } from "./chromeCardBase";

export interface MonetizationCardData {
  recipientName?: string | null;
  recipientAvatarDataUri?: string | null;
}

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 675;
const backgroundPath = resolve(
  appAssetsDirectory,
  "monetization-card-background.png",
);
const fontPath = resolve(
  appAssetsDirectory,
  "fonts/DynaPuff-Bold.ttf",
);

let backgroundDataUriPromise: Promise<string> | undefined;

function getBackgroundDataUri(): Promise<string> {
  backgroundDataUriPromise ??= readFile(backgroundPath).then(
    (buf) => `data:image/png;base64,${buf.toString("base64")}`,
  );
  return backgroundDataUriPromise;
}

const confettiPieces = [
  { x: 310, y: 102, color: "#ff7a45", rotate: -24, shape: "rect" },
  { x: 430, y: 136, color: "#31e3df", rotate: 28, shape: "circle" },
  { x: 550, y: 92, color: "#ffd166", rotate: 15, shape: "rect" },
  { x: 670, y: 124, color: "#d99aff", rotate: -39, shape: "circle" },
  { x: 795, y: 90, color: "#65e88c", rotate: 31, shape: "rect" },
  { x: 915, y: 148, color: "#ff7a45", rotate: -17, shape: "circle" },
  { x: 295, y: 518, color: "#ffd166", rotate: 34, shape: "circle" },
  { x: 445, y: 556, color: "#ff7a45", rotate: -32, shape: "rect" },
  { x: 600, y: 534, color: "#65e88c", rotate: 22, shape: "circle" },
  { x: 760, y: 558, color: "#31e3df", rotate: -18, shape: "rect" },
  { x: 905, y: 506, color: "#d99aff", rotate: 39, shape: "circle" },
  { x: 245, y: 218, color: "#ffd166", rotate: -31, shape: "rect" },
  { x: 960, y: 232, color: "#65e88c", rotate: 19, shape: "rect" },
  { x: 262, y: 424, color: "#d99aff", rotate: 26, shape: "circle" },
  { x: 890, y: 196, color: "#ff7a45", rotate: -14, shape: "circle" },
  { x: 375, y: 516, color: "#31e3df", rotate: 37, shape: "rect" },
  { x: 830, y: 512, color: "#ffd166", rotate: -28, shape: "rect" },
  { x: 510, y: 112, color: "#ff7a45", rotate: 12, shape: "circle" },
  { x: 705, y: 538, color: "#d99aff", rotate: -11, shape: "circle" },
  { x: 948, y: 408, color: "#31e3df", rotate: 33, shape: "rect" },
  { x: 335, y: 168, color: "#65e88c", rotate: -22, shape: "rect" },
] as const;

function renderConfetti(): string {
  return confettiPieces
    .map((piece) =>
      piece.shape === "circle"
        ? `<circle cx="${piece.x}" cy="${piece.y}" r="8" fill="${piece.color}" stroke="#171820" stroke-width="2" />`
        : `<rect x="${piece.x - 5}" y="${piece.y - 11}" width="10" height="22" rx="2" fill="${piece.color}" stroke="#171820" stroke-width="2" transform="rotate(${piece.rotate} ${piece.x} ${piece.y})" />`,
    )
    .join("");
}

function buildMonetizationCardSvg(
  backgroundDataUri: string,
  _data: MonetizationCardData,
): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
  <defs>
    <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff1a3" />
      <stop offset=".45" stop-color="#ffd458" />
      <stop offset="1" stop-color="#d78b17" />
    </linearGradient>
    <style>
      text { font-family: "DynaPuff", "DejaVu Sans", Arial, sans-serif; font-weight: 700; }
      .ol { paint-order: stroke; stroke: #14161c; stroke-width: 4px; stroke-linejoin: round; }
    </style>
  </defs>
  <image href="${backgroundDataUri}" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" preserveAspectRatio="xMidYMid slice" />
  <rect x="220" y="140" width="760" height="395" rx="38" fill="#14141d" fill-opacity=".74" stroke="#ffe08a" stroke-opacity=".8" stroke-width="3" />
  ${renderConfetti()}
  <g text-anchor="middle" fill="#fbf8ee">
    <text class="ol" x="600" y="246" font-size="33">CONGRATULATIONS, YOU'VE BEEN</text>
    <text x="600" y="366" font-size="104" letter-spacing="-2" fill="url(#gold)" stroke="#4b2b16" stroke-width="7" stroke-linejoin="round" paint-order="stroke">MONETIZED</text>
    <text class="ol" x="600" y="454" font-size="28">Welcome to Scanny Caller Rewards</text>
  </g>
  </svg>`;
}

export async function generateMonetizationCardImage(
  data: MonetizationCardData = {},
  _options?: { format?: ChromeCardFormat },
): Promise<Buffer> {
  const backgroundDataUri = await getBackgroundDataUri();
  const svg = buildMonetizationCardSvg(backgroundDataUri, data);
  return new Resvg(svg, {
    fitTo: { mode: "width", value: CARD_WIDTH },
    font: {
      loadSystemFonts: true,
      fontFiles: [fontPath],
      defaultFontFamily: "DynaPuff",
    },
  })
    .render()
    .asPng();
}
