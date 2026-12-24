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
  "fonts/DynaPuff-variable.ttf",
);

let backgroundDataUriPromise: Promise<string> | undefined;

function getBackgroundDataUri(): Promise<string> {
  backgroundDataUriPromise ??= readFile(backgroundPath).then(
    (buf) => `data:image/png;base64,${buf.toString("base64")}`,
  );
  return backgroundDataUriPromise;
}

const confettiPieces = [
  { x: 590, y: 105, color: "#ff7a45", rotate: -24, shape: "rect" },
  { x: 691, y: 143, color: "#31e3df", rotate: 28, shape: "circle" },
  { x: 793, y: 95, color: "#ffd166", rotate: 15, shape: "rect" },
  { x: 894, y: 128, color: "#d99aff", rotate: -39, shape: "circle" },
  { x: 1017, y: 91, color: "#65e88c", rotate: 31, shape: "rect" },
  { x: 1102, y: 158, color: "#ff7a45", rotate: -17, shape: "circle" },
  { x: 572, y: 505, color: "#ffd166", rotate: 34, shape: "circle" },
  { x: 705, y: 549, color: "#ff7a45", rotate: -32, shape: "rect" },
  { x: 852, y: 526, color: "#65e88c", rotate: 22, shape: "circle" },
  { x: 1009, y: 550, color: "#31e3df", rotate: -18, shape: "rect" },
  { x: 1123, y: 492, color: "#d99aff", rotate: 39, shape: "circle" },
  { x: 537, y: 220, color: "#ffd166", rotate: -31, shape: "rect" },
  { x: 1140, y: 236, color: "#65e88c", rotate: 19, shape: "rect" },
  { x: 548, y: 420, color: "#d99aff", rotate: 26, shape: "circle" },
  { x: 1070, y: 201, color: "#ff7a45", rotate: -14, shape: "circle" },
  { x: 638, y: 507, color: "#31e3df", rotate: 37, shape: "rect" },
  { x: 1050, y: 500, color: "#ffd166", rotate: -28, shape: "rect" },
  { x: 760, y: 116, color: "#ff7a45", rotate: 12, shape: "circle" },
  { x: 952, y: 529, color: "#d99aff", rotate: -11, shape: "circle" },
  { x: 1128, y: 403, color: "#31e3df", rotate: 33, shape: "rect" },
  { x: 610, y: 170, color: "#65e88c", rotate: -22, shape: "rect" },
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
  data: MonetizationCardData,
): string {
  const recipientInitial =
    Array.from(
      (data.recipientName ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase(),
    )
      .slice(0, 1)
      .join("") || "?";
  const recipientAvatarDataUri =
    data.recipientAvatarDataUri &&
    data.recipientAvatarDataUri.length <= 2_000_000 &&
    /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(
      data.recipientAvatarDataUri,
    )
      ? data.recipientAvatarDataUri
      : null;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
  <defs>
    <linearGradient id="welcomePanel" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#161620" stop-opacity=".62" />
      <stop offset="1" stop-color="#11121b" stop-opacity=".84" />
    </linearGradient>
    <linearGradient id="welcomeGold" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff1a3" />
      <stop offset=".42" stop-color="#ffd458" />
      <stop offset="1" stop-color="#d78b17" />
    </linearGradient>
    <clipPath id="welcomeRecipientAvatarClip">
      <circle cx="1118" cy="174" r="27" />
    </clipPath>
    <style>
      text { font-family: "DynaPuff", "DejaVu Sans", Arial, sans-serif; font-weight: 700; }
      .outlined { paint-order: stroke fill; stroke: #19151a; stroke-width: 4px; stroke-linejoin: round; }
      .hero { paint-order: stroke fill; stroke: #4b2b16; stroke-width: 7px; stroke-linejoin: round; }
    </style>
  </defs>
  <image href="${backgroundDataUri}" x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" preserveAspectRatio="xMidYMid slice" />
  <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#10111a" opacity=".08" />
  <rect x="488" y="136" width="680" height="408" rx="38" fill="url(#welcomePanel)" stroke="#ffe08a" stroke-opacity=".78" stroke-width="3" />
  ${renderConfetti()}
  <circle cx="1118" cy="174" r="30" fill="#16181d" stroke="#ffe08a" stroke-opacity=".85" stroke-width="2" />
  ${
    recipientAvatarDataUri
      ? `<image href="${recipientAvatarDataUri}" x="1091" y="147" width="54" height="54" preserveAspectRatio="xMidYMid slice" clip-path="url(#welcomeRecipientAvatarClip)" />`
      : `<text x="1118" y="183" text-anchor="middle" fill="#ffffff" font-size="24" class="outlined">${recipientInitial}</text>`
  }
  <text x="828" y="245" text-anchor="middle" fill="#ffffff" font-size="27" letter-spacing="1" class="outlined">CONGRATULATIONS, YOU'VE BEEN</text>
  <text x="828" y="356" text-anchor="middle" fill="url(#welcomeGold)" font-size="75" letter-spacing="-2" class="hero">MONETIZED</text>
  <path d="M654 390 H1002" stroke="#ffe08a" stroke-opacity=".65" stroke-width="2" />
  <text x="828" y="434" text-anchor="middle" fill="#f7f2df" font-size="18" letter-spacing="2" class="outlined">WELCOME TO SCANNY CALLER REWARDS</text>
  <text x="828" y="481" text-anchor="middle" fill="#e6e1ed" font-size="16" class="outlined">Connect your payout wallet in a private bot chat</text>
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
