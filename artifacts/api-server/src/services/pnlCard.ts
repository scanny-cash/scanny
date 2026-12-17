import { Resvg } from "@resvg/resvg-js";

export interface PnlCardData {
  tokenName: string;
  tokenSymbol: string;
  imageUrl: string | null;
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
const CARD_HEIGHT = 630;
const MAX_TOKEN_IMAGE_BYTES = 2 * 1024 * 1024;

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

function initials(symbol: string): string {
  const normalized = symbol.trim().replace(/^\$/, "");
  return shorten(normalized || "?", 3).toUpperCase();
}

async function fetchTokenImageDataUri(imageUrl: string | null): Promise<string | null> {
  if (!imageUrl) return null;

  try {
    const url = new URL(imageUrl);
    if (
      url.protocol !== "https:" ||
      !(url.hostname === "dexscreener.com" || url.hostname.endsWith(".dexscreener.com"))
    ) {
      return null;
    }

    const response = await fetch(url, {
      signal: AbortSignal.timeout(2500),
      redirect: "error",
      headers: { Accept: "image/png,image/jpeg,image/webp" },
    });
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
    if (!contentType || !["image/png", "image/jpeg", "image/webp"].includes(contentType)) {
      return null;
    }
    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_TOKEN_IMAGE_BYTES) return null;

    const imageBytes = new Uint8Array(await response.arrayBuffer());
    if (imageBytes.length === 0 || imageBytes.length > MAX_TOKEN_IMAGE_BYTES) return null;
    return `data:${contentType};base64,${Buffer.from(imageBytes).toString("base64")}`;
  } catch {
    return null;
  }
}

function buildPnlCardSvg(data: PnlCardData, imageDataUri: string | null): string {
  const tokenName = escapeXml(shorten(data.tokenName.trim() || "Unknown token", 36));
  const tokenSymbol = escapeXml(shorten(data.tokenSymbol.trim() || "UNKNOWN", 14));
  const caller = escapeXml(shorten(data.caller.trim() || "Caller", 28));
  const mint = escapeXml(shorten(data.mint, 16));
  const tokenImage = imageDataUri
    ? `<image href="${imageDataUri}" x="86" y="96" width="138" height="138" preserveAspectRatio="xMidYMid slice" clip-path="url(#avatarClip)" />`
    : `<text x="155" y="184" text-anchor="middle" class="avatarText">${escapeXml(initials(data.tokenSymbol))}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
  <defs>
    <linearGradient id="background" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#08131f" />
      <stop offset="0.55" stop-color="#101e2e" />
      <stop offset="1" stop-color="#1b1730" />
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#4de0b7" />
      <stop offset="1" stop-color="#46a6ff" />
    </linearGradient>
    <linearGradient id="glow" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#34d399" stop-opacity=".18" />
      <stop offset="1" stop-color="#8b5cf6" stop-opacity=".08" />
    </linearGradient>
    <clipPath id="avatarClip"><circle cx="155" cy="165" r="69" /></clipPath>
    <style>
      text { font-family: Inter, "DejaVu Sans", Arial, sans-serif; }
      .muted { fill: #9aacc0; }
      .label { font-size: 19px; font-weight: 700; letter-spacing: 2px; }
      .value { fill: #f7fbff; font-size: 30px; font-weight: 700; }
      .avatarText { fill: #d8fff3; font-size: 44px; font-weight: 800; }
    </style>
  </defs>
  <rect width="1200" height="630" rx="34" fill="url(#background)" />
  <rect x="1.5" y="1.5" width="1197" height="627" rx="33" fill="none" stroke="#344357" stroke-width="3" />
  <circle cx="1050" cy="108" r="248" fill="url(#glow)" />
  <path d="M0 470 C260 410 410 545 700 465 S1040 385 1200 430 V630 H0Z" fill="#0a111c" opacity=".5" />
  <rect x="78" y="66" width="148" height="5" rx="2.5" fill="url(#accent)" />
  <text x="256" y="76" fill="#b7c8d9" font-size="17" font-weight="700" letter-spacing="4">TOKEN PERFORMANCE</text>
  <circle cx="155" cy="165" r="76" fill="#182b3b" stroke="#4de0b7" stroke-width="3" />
  <circle cx="155" cy="165" r="69" fill="#153747" />
  ${tokenImage}
  <text x="256" y="139" fill="#f5f9ff" font-size="42" font-weight="800">${tokenName}</text>
  <text x="258" y="184" fill="#4de0b7" font-size="23" font-weight="800" letter-spacing="2">$${tokenSymbol}</text>
  <text x="258" y="222" class="muted" font-size="17">${escapeXml(data.trackingLabel)} by @${caller} · ${escapeXml(data.callAge)} ago</text>
  <line x1="78" y1="274" x2="1122" y2="274" stroke="#344357" stroke-width="2" />
  <text x="82" y="330" class="muted label">PEAK MULTIPLIER</text>
  <text x="82" y="416" fill="#57e0b5" font-size="82" font-weight="800">${escapeXml(data.peakMultiplier)}<tspan font-size="45">x</tspan></text>
  <text x="84" y="466" class="muted" font-size="21">Current: ${escapeXml(data.currentMultiplier)}x</text>
  <text x="82" y="550" class="muted" font-size="16" font-weight="700" letter-spacing="2">SOLANA · LIVE MARKET-CAP MULTIPLE</text>
  <text x="82" y="579" fill="#74879b" font-size="13">Mint ${mint}…</text>
  <rect x="650" y="292" width="472" height="78" rx="16" fill="#172638" stroke="#344357" stroke-width="2" />
  <text x="680" y="321" class="muted label">ENTRY MARKET CAP</text>
  <text x="680" y="352" class="value">${escapeXml(data.entryMarketCap)}</text>
  <rect x="650" y="382" width="472" height="78" rx="16" fill="#172638" stroke="#344357" stroke-width="2" />
  <text x="680" y="411" class="muted label">CURRENT MARKET CAP</text>
  <text x="680" y="442" class="value">${escapeXml(data.currentMarketCap)}</text>
  <rect x="650" y="472" width="472" height="78" rx="16" fill="#172638" stroke="#344357" stroke-width="2" />
  <text x="680" y="501" class="muted label">PEAK MARKET CAP</text>
  <text x="680" y="532" class="value">${escapeXml(data.peakMarketCap)}</text>
  <text x="1120" y="590" text-anchor="end" fill="#74879b" font-size="14">Market-cap change only · Not realized profit</text>
  </svg>`;
}

export async function generatePnlCardImage(data: PnlCardData): Promise<Buffer> {
  const imageDataUri = await fetchTokenImageDataUri(data.imageUrl);
  const svg = buildPnlCardSvg(data, imageDataUri);
  return new Resvg(svg, {
    fitTo: { mode: "width", value: CARD_WIDTH },
    font: { loadSystemFonts: true },
  }).render().asPng();
}
