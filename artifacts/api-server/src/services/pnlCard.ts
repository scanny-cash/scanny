import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import type { PnlChartCandle } from "./marketChart";

export interface PnlCardData {
  tokenName: string;
  tokenSymbol: string;
  tokenImageUrl?: string | null;
  tokenAvatarDataUri?: string | null;
  peakMultiplier: string;
  entryMarketCap: string;
  currentMarketCap: string;
  peakMarketCap: string;
  trackingLabel: string;
  callAge: string;
  caller: string;
  referralCode: string;
  callerAvatarUrl?: string | null;
  callerAvatarDataUri?: string | null;
  candles?: PnlChartCandle[];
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
const MAX_CALLER_AVATAR_BYTES = 1_000_000;
const MAX_TOKEN_IMAGE_BYTES = 2_000_000;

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

function tokenInitials(symbol: string): string {
  const normalized = symbol.trim().replace(/^\$/, "");
  return shorten(normalized || "?", 3).toUpperCase();
}

export function normalizePnlCandles(
  input: PnlChartCandle[],
  nowSeconds = Math.floor(Date.now() / 1000),
): PnlChartCandle[] {
  const endTime = Math.floor(nowSeconds / 60) * 60;
  const startTime = endTime - 31 * 60;
  const byMinute = new Map<number, PnlChartCandle>();

  for (const candle of input) {
    if (
      !Number.isFinite(candle.timeSec) ||
      ![candle.open, candle.high, candle.low, candle.close].every(
        (value) => Number.isFinite(value) && value > 0,
      )
    ) {
      continue;
    }
    const bucket = Math.floor(candle.timeSec / 60) * 60;
    if (bucket < startTime || bucket > endTime) continue;
    byMinute.set(bucket, {
      ...candle,
      high: Math.max(candle.open, candle.high, candle.low, candle.close),
      low: Math.min(candle.open, candle.high, candle.low, candle.close),
    });
  }

  if (byMinute.size === 0) return [];

  const firstObserved = [...byMinute.entries()].sort(([a], [b]) => a - b)[0]![1];
  let previousClose: number | null = firstObserved.open;
  const candles: PnlChartCandle[] = [];

  for (let index = 0; index < 32; index += 1) {
    const timeSec = startTime + index * 60;
    const observed = byMinute.get(timeSec);
    if (observed) {
      candles.push(observed);
      previousClose = observed.close;
    } else if (previousClose !== null) {
      candles.push({
        timeSec,
        open: previousClose,
        high: previousClose,
        low: previousClose,
        close: previousClose,
      });
    }
  }

  return candles;
}

export function buildPnlCandlestickChartMarkup(
  input: PnlChartCandle[],
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const candles = normalizePnlCandles(input, nowSeconds);
  if (candles.length !== 32) return "";

  const panelX = 52;
  const panelY = 108;
  const panelWidth = 500;
  const panelHeight = 294;
  const plotLeft = 82;
  const plotTop = 164;
  const plotWidth = 438;
  const plotHeight = 202;
  const values = candles.flatMap((candle) => [
    candle.low,
    candle.high,
    candle.open,
    candle.close,
  ]);
  let minLog = Math.log(Math.min(...values));
  let maxLog = Math.log(Math.max(...values));
  if (maxLog - minLog < 0.0001) {
    minLog -= 0.05;
    maxLog += 0.05;
  }
  const yFor = (value: number) =>
    plotTop + ((maxLog - Math.log(value)) / (maxLog - minLog)) * plotHeight;
  const slotWidth = plotWidth / candles.length;
  const bodyWidth = Math.min(8, slotWidth * 0.62);
  const gridLines = [0, 1, 2, 3]
    .map((index) => {
      const y = plotTop + (plotHeight * index) / 3;
      return `<line x1="${plotLeft}" y1="${y.toFixed(1)}" x2="${(plotLeft + plotWidth).toFixed(1)}" y2="${y.toFixed(1)}" stroke="#f4f3fb" stroke-opacity=".18" stroke-width="1" />`;
    })
    .join("");
  const candleMarkup = candles
    .map((candle, index) => {
      const centerX = plotLeft + slotWidth * (index + 0.5);
      const highY = yFor(candle.high);
      const lowY = yFor(candle.low);
      const openY = yFor(candle.open);
      const closeY = yFor(candle.close);
      const top = Math.min(openY, closeY);
      const bodyHeight = Math.max(4, Math.abs(closeY - openY));
      const color = candle.close >= candle.open ? "#4be0a3" : "#ff6684";
      return `<line x1="${centerX.toFixed(1)}" y1="${highY.toFixed(1)}" x2="${centerX.toFixed(1)}" y2="${lowY.toFixed(1)}" stroke="${color}" stroke-width="2" stroke-linecap="round" /><rect x="${(centerX - bodyWidth / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bodyWidth.toFixed(1)}" height="${bodyHeight.toFixed(1)}" rx="3" fill="${color}" />`;
    })
    .join("");

  return `<g aria-label="32 one-minute market-cap candles">
    <rect x="${panelX}" y="${panelY}" width="${panelWidth}" height="${panelHeight}" rx="18" fill="#10101b" fill-opacity=".60" stroke="#f0eff7" stroke-opacity=".32" stroke-width="1.5" />
    <text x="${panelX + 24}" y="${panelY + 29}" fill="#f5f2fc" fill-opacity=".94" font-size="15" letter-spacing="1.2">MCAP · 1M</text>
    <text x="${panelX + panelWidth - 22}" y="${panelY + 29}" text-anchor="end" fill="#f5f2fc" fill-opacity=".72" font-size="12" letter-spacing=".6">32 CANDLES</text>
    ${gridLines}
    ${candleMarkup}
  </g>`;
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

async function getTokenAvatarDataUri(data: PnlCardData): Promise<string | null> {
  const inlineData = data.tokenAvatarDataUri?.trim();
  if (
    inlineData &&
    inlineData.length <= MAX_TOKEN_IMAGE_BYTES * 2 &&
    /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(inlineData)
  ) {
    return inlineData;
  }

  if (!data.tokenImageUrl) return null;

  try {
    const url = new URL(data.tokenImageUrl);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.hostname !== "dexscreener.com" &&
        !url.hostname.endsWith(".dexscreener.com"))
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
    if (
      !contentType ||
      !["image/png", "image/jpeg", "image/webp"].includes(contentType)
    ) {
      return null;
    }
    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_TOKEN_IMAGE_BYTES) return null;

    const image = new Uint8Array(await response.arrayBuffer());
    if (image.length === 0 || image.length > MAX_TOKEN_IMAGE_BYTES) return null;
    return `data:${contentType};base64,${Buffer.from(image).toString("base64")}`;
  } catch {
    return null;
  }
}

async function getCallerAvatarDataUri(data: PnlCardData): Promise<string | null> {
  const inlineData = data.callerAvatarDataUri?.trim();
  if (
    inlineData &&
    inlineData.length <= MAX_CALLER_AVATAR_BYTES * 2 &&
    /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(inlineData)
  ) {
    return inlineData;
  }

  if (!data.callerAvatarUrl) return null;

  try {
    const url = new URL(data.callerAvatarUrl);
    if (
      url.protocol !== "https:" ||
      (url.hostname !== "cdn.discordapp.com" &&
        url.hostname !== "media.discordapp.net")
    ) {
      return null;
    }
    url.pathname = url.pathname.replace(/\.(?:webp|gif|jpe?g)$/i, ".png");
    if (url.searchParams.has("format")) url.searchParams.set("format", "png");
    url.searchParams.set("size", "128");

    const response = await fetch(url, {
      signal: AbortSignal.timeout(2500),
      redirect: "error",
      headers: { Accept: "image/png,image/jpeg" },
    });
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
    if (!contentType || !["image/png", "image/jpeg"].includes(contentType)) {
      return null;
    }
    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_CALLER_AVATAR_BYTES) return null;

    const image = new Uint8Array(await response.arrayBuffer());
    if (image.length === 0 || image.length > MAX_CALLER_AVATAR_BYTES) return null;
    return `data:${contentType};base64,${Buffer.from(image).toString("base64")}`;
  } catch {
    return null;
  }
}

function buildPnlCardSvg(
  data: PnlCardData,
  backgroundDataUri: string,
  callerAvatarDataUri: string | null,
  tokenAvatarDataUri: string | null,
): string {
  const tokenName = escapeXml(shorten(data.tokenName.trim() || "Unknown token", 36).toUpperCase());
  const tokenSymbol = escapeXml(shorten(data.tokenSymbol.trim() || "UNKNOWN", 14).toUpperCase());
  const safeTokenInitials = escapeXml(tokenInitials(data.tokenSymbol));
  const caller = escapeXml(shorten(callerHandle(data.caller.trim() || "Caller"), 32));
  const referralCode = escapeXml(
    data.referralCode.trim().replace(/^@/, "").replace(/[^a-zA-Z0-9_.-]/g, "") ||
      "username",
  );
  const callerFontSize = Math.min(
    33,
    Math.max(22, Math.floor(500 / Math.max(12, caller.length * 0.68))),
  );
  const callerWidth = caller.length * callerFontSize * 0.68;
  const callerAvatarX = Math.max(520, Math.floor(1110 - callerWidth - 16 - 44));
  const callerAvatarCenterX = callerAvatarX + 22;
  const callerTextX = callerAvatarX + 60;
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
  const trimmedTrackingLabel = data.trackingLabel.replace(/^first\s+/i, "").trim();
  const trackingLabel = trimmedTrackingLabel
    ? `${trimmedTrackingLabel[0]!.toUpperCase()}${trimmedTrackingLabel.slice(1)}`
    : "Scanned";
  const callLine = `${trackingLabel} at ${data.entryMarketCap} | ${data.callAge}`;
  const callLineMarkup = `<tspan fill="#f1edf8">${escapeXml(`${trackingLabel} at `)}</tspan><tspan fill="url(#iridescent)" style="fill:url(#iridescent)">${escapeXml(data.entryMarketCap)}</tspan><tspan fill="#f1edf8">${escapeXml(` | ${data.callAge}`)}</tspan>`;
  const callLineSize = Math.min(
    30,
    Math.max(19, Math.floor(700 / Math.max(24, callLine.length * 0.62))),
  );
  const currentAndPeak = `Current ${data.currentMarketCap} | Peak ${data.peakMarketCap}`;
  const currentAndPeakSize = Math.min(
    23,
    Math.max(15, Math.floor(700 / Math.max(30, currentAndPeak.length * 0.64))),
  );
  const candlestickChart = data.candles?.length
    ? buildPnlCandlestickChartMarkup(data.candles)
    : "";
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
    <clipPath id="callerAvatarClip">
      <circle cx="${callerAvatarCenterX}" cy="536" r="22" />
    </clipPath>
    <clipPath id="tokenAvatarClip">
      <circle cx="600" cy="46" r="34" />
    </clipPath>
    <style>
      text { font-family: "DynaPuff", "DejaVu Sans", Arial, sans-serif; font-weight: 700; }
      .outlined { paint-order: stroke; stroke: #171622; stroke-width: 3px; stroke-linejoin: round; }
      .heroMultiplier { paint-order: stroke fill; stroke: url(#iridescent); stroke-width: 1px; stroke-linejoin: round; }
    </style>
  </defs>
  <image href="${backgroundDataUri}" x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" preserveAspectRatio="xMidYMid slice" />
  <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#090814" opacity=".12" />
  <rect x="330" y="0" width="870" height="${CARD_HEIGHT}" fill="url(#rightShade)" />
  ${candlestickChart}
  <circle cx="600" cy="46" r="39" fill="#151420" stroke="url(#iridescent)" stroke-width="3" />
  ${tokenAvatarDataUri
    ? `<image href="${tokenAvatarDataUri}" x="566" y="12" width="68" height="68" preserveAspectRatio="xMidYMid slice" clip-path="url(#tokenAvatarClip)" />`
    : `<text x="600" y="54" text-anchor="middle" fill="#ffffff" font-size="24" class="outlined">${safeTokenInitials}</text>`}
  <text x="1116" y="132" text-anchor="end" fill="#ffffff" font-size="${titleSize}" class="outlined">${tokenName}</text>
  <text x="1114" y="178" text-anchor="end" fill="#ffffff" font-size="25" letter-spacing="3" class="outlined">$${tokenSymbol}</text>
  <text x="1114" y="344" text-anchor="end" fill="url(#iridescent)" font-size="${heroSize}" letter-spacing="-3" class="heroMultiplier">${safeHeroMultiplier}</text>
  <text x="1110" y="411" text-anchor="end" fill="#f1edf8" font-size="${callLineSize}" class="outlined">${callLineMarkup}</text>
  <text x="1110" y="458" text-anchor="end" fill="#ffffff" font-size="${currentAndPeakSize}" class="outlined">${escapeXml(currentAndPeak)}</text>
  <line x1="680" y1="482" x2="1110" y2="482" stroke="url(#iridescent)" stroke-opacity=".62" stroke-width="2" />
  <circle cx="${callerAvatarCenterX}" cy="536" r="24" fill="#151420" stroke="url(#iridescent)" stroke-width="2" />
  ${callerAvatarDataUri
    ? `<image href="${callerAvatarDataUri}" x="${callerAvatarX}" y="514" width="44" height="44" preserveAspectRatio="xMidYMid slice" clip-path="url(#callerAvatarClip)" />`
    : `<text x="${callerAvatarCenterX}" y="544" text-anchor="middle" fill="#ffffff" font-size="22" class="outlined">${escapeXml(caller.slice(1, 2).toUpperCase() || "?")}</text>`}
  <text x="${callerTextX}" y="548" fill="#ffffff" font-size="${callerFontSize}" class="outlined">${caller}</text>
  <text x="60" y="621" text-anchor="start" fill="#ffffff" font-size="20" class="outlined">Get paid to call coins on solana for FREE!</text>
  <text x="1140" y="621" text-anchor="end" fill="#f1edf8" font-size="18" class="outlined">25% earnings bonus with <tspan fill="url(#iridescent)" style="fill:url(#iridescent)">Usescan.bot/${referralCode}</tspan></text>
  </svg>`;
}

export async function generatePnlCardImage(data: PnlCardData): Promise<Buffer> {
  const [backgroundDataUri, callerAvatarDataUri, tokenAvatarDataUri] = await Promise.all([
    getPnlBackgroundDataUri(),
    getCallerAvatarDataUri(data),
    getTokenAvatarDataUri(data),
  ]);
  const svg = buildPnlCardSvg(
    data,
    backgroundDataUri,
    callerAvatarDataUri,
    tokenAvatarDataUri,
  );
  return new Resvg(svg, {
    fitTo: { mode: "width", value: CARD_WIDTH },
    font: {
      loadSystemFonts: true,
      fontFiles: [pnlFontPath],
      defaultFontFamily: "DynaPuff",
    },
  }).render().asPng();
}
