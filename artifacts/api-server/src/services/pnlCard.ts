import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";

export interface PnlCardData {
  tokenName: string;
  tokenSymbol: string;
  currentMultiplier: string;
  peakMultiplier: string;
  entryMarketCap: string;
  currentMarketCap: string;
  peakMarketCap: string;
  trackingLabel: string;
  callAge: string;
  caller: string;
  mint: string;
}

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 675;
const pnlBackgroundPath = resolve(
  process.cwd(),
  "assets/pnl-card-background.jpg",
);
const pnlFontPath = resolve(
  process.cwd(),
  "assets/fonts/DynaPuff-variable.ttf",
);
let pnlBackgroundPromise: Promise<string> | undefined;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function shorten(value: string, maxCharacters: number): string {
  const characters = Array.from(value);
  if (characters.length <= maxCharacters) return value;
  return `${characters.slice(0, maxCharacters - 1).join("")}…`;
}

function formatHeroMultiplier(value: string): string {
  const multiplier = Number(value);
  if (!Number.isFinite(multiplier)) return `${value}x`;
  if (Number.isInteger(multiplier)) {
    return `${multiplier.toLocaleString("en-US")}x`;
  }
  return `${multiplier.toFixed(2)}x`;
}

function callerHandle(value: string): string {
  const match = value.match(/\(@([^)]+)\)$/);
  return match ? `@${match[1]}` : value;
}

async function getPnlBackgroundDataUri(): Promise<string> {
  pnlBackgroundPromise ??= readFile(pnlBackgroundPath).then((image) => {
    if (image.length === 0) {
      throw new Error(`PnL card background is empty: ${pnlBackgroundPath}`);
    }
    return `data:image/jpeg;base64,${image.toString("base64")}`;
  });
  return pnlBackgroundPromise;
}

function buildPnlCardSvg(data: PnlCardData, backgroundDataUri: string): string {
  const tokenName = escapeXml(shorten(data.tokenName.trim() || "Unknown token", 36).toUpperCase());
  const tokenSymbol = escapeXml(shorten(data.tokenSymbol.trim() || "UNKNOWN", 14).toUpperCase());
  const caller = escapeXml(shorten(callerHandle(data.caller.trim() || "Caller"), 32));
  const mint = escapeXml(shorten(data.mint, 16));
  const heroMultiplier = formatHeroMultiplier(data.peakMultiplier);
  const safeHeroMultiplier = escapeXml(heroMultiplier);
  const titleSize = Math.min(
    58,
    Math.max(32, Math.floor(680 / Math.max(10, tokenName.length * 0.66))),
  );
  const heroSize = Math.min(
    150,
    Math.max(64, Math.floor(650 / Math.max(4, heroMultiplier.length * 0.7))),
  );
  const callLine = `${data.trackingLabel} at ${data.entryMarketCap} · ${data.callAge}`;
  const callLineSize = Math.min(
    30,
    Math.max(19, Math.floor(700 / Math.max(24, callLine.length * 0.62))),
  );
  const currentAndPeak = `Current ${formatHeroMultiplier(data.currentMultiplier)} · MC ${data.currentMarketCap} · Peak MC ${data.peakMarketCap}`;
  const currentAndPeakSize = Math.min(
    23,
    Math.max(15, Math.floor(700 / Math.max(30, currentAndPeak.length * 0.64))),
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
  <defs>
    <linearGradient id="rightShade" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#070712" stop-opacity="0" />
      <stop offset=".34" stop-color="#11101c" stop-opacity=".36" />
      <stop offset="1" stop-color="#11101c" stop-opacity=".78" />
    </linearGradient>
    <linearGradient id="chrome" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" />
      <stop offset=".16" stop-color="#dce7f2" />
      <stop offset=".32" stop-color="#8a98aa" />
      <stop offset=".48" stop-color="#f8fcff" />
      <stop offset=".67" stop-color="#bdc8d5" />
      <stop offset=".83" stop-color="#f0e7ff" />
      <stop offset="1" stop-color="#778599" />
    </linearGradient>
    <linearGradient id="iridescent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#a5efff" />
      <stop offset=".48" stop-color="#f0ddff" />
      <stop offset="1" stop-color="#b2c8ff" />
    </linearGradient>
    <style>
      text { font-family: "DynaPuff", "DejaVu Sans", Arial, sans-serif; font-weight: 700; }
      .outlined { paint-order: stroke; stroke: #171622; stroke-width: 3px; stroke-linejoin: round; }
    </style>
  </defs>
  <image href="${backgroundDataUri}" x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" preserveAspectRatio="xMidYMid slice" />
  <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#090814" opacity=".12" />
  <rect x="330" y="0" width="870" height="${CARD_HEIGHT}" fill="url(#rightShade)" />
  <text x="1116" y="132" text-anchor="end" fill="url(#chrome)" font-size="${titleSize}" class="outlined">${tokenName}</text>
  <text x="1114" y="178" text-anchor="end" fill="url(#iridescent)" font-size="25" letter-spacing="3" class="outlined">$${tokenSymbol}</text>
  <text x="1114" y="222" text-anchor="end" fill="#dce4f0" font-size="18" letter-spacing="3" class="outlined">PEAK MULTIPLE</text>
  <text x="1114" y="344" text-anchor="end" fill="url(#chrome)" font-size="${heroSize}" letter-spacing="-3" class="outlined">${safeHeroMultiplier}</text>
  <text x="1110" y="411" text-anchor="end" fill="#f1edf8" font-size="${callLineSize}" class="outlined">${escapeXml(callLine)}</text>
  <text x="1110" y="458" text-anchor="end" fill="url(#iridescent)" font-size="${currentAndPeakSize}" class="outlined">${escapeXml(currentAndPeak)}</text>
  <line x1="680" y1="482" x2="1110" y2="482" stroke="url(#iridescent)" stroke-opacity=".62" stroke-width="2" />
  <text x="1110" y="548" text-anchor="end" fill="url(#chrome)" font-size="33" class="outlined">${caller}</text>
  <text x="1110" y="585" text-anchor="end" fill="#d4d4e2" font-size="15" letter-spacing="1" class="outlined">MINT ${mint}… · MARKET-CAP MULTIPLE</text>
  </svg>`;
}

export async function generatePnlCardImage(data: PnlCardData): Promise<Buffer> {
  const backgroundDataUri = await getPnlBackgroundDataUri();
  const svg = buildPnlCardSvg(data, backgroundDataUri);
  return new Resvg(svg, {
    fitTo: { mode: "width", value: CARD_WIDTH },
    font: {
      loadSystemFonts: true,
      fontFiles: [pnlFontPath],
      defaultFontFamily: "DynaPuff",
    },
  }).render().asPng();
}
