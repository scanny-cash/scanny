import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { logger } from "../lib/logger";
import { PNL_CANDLE_COUNT, type PnlChartCandle } from "./marketChart";
import { normalizeImageToPng } from "./imageNormalization";

export interface PnlCardData {
  tokenName: string;
  tokenSymbol: string;
  tokenMint?: string | null;
  tokenImageUrl?: string | null;
  tokenFallbackImageUrl?: string | null;
  tokenAvatarDataUri?: string | null;
  peakMultiplier: string;
  entryMarketCap: string;
  currentMarketCap: string;
  peakMarketCap: string;
  peakLabel?: string;
  trackingLabel: string;
  callAge: string;
  caller: string;
  referralCode: string;
  callerAvatarUrl?: string | null;
  callerAvatarDataUri?: string | null;
  candles?: PnlChartCandle[];
  chartStartTimeSec?: number;
  chartEndTimeSec?: number;
}

export interface EarningsCardData {
  amountUsd: number;
  paidAt?: Date | string;
  isTotal?: boolean;
  recipientName?: string | null;
  recipientAvatarDataUri?: string | null;
}

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 675;
const pnlBackgroundPath = resolve(
  process.cwd(),
  "assets/pnl-card-background.jpg",
);
const earningsBackgroundPath = resolve(
  process.cwd(),
  "assets/earnings-card-background.jpg",
);
const pnlFontPath = resolve(
  process.cwd(),
  "assets/fonts/DynaPuff-variable.ttf",
);
let pnlBackgroundPromise: Promise<string> | undefined;
let earningsBackgroundPromise: Promise<string> | undefined;
const MAX_CALLER_AVATAR_BYTES = 1_000_000;
const MAX_TOKEN_IMAGE_BYTES = 2_000_000;
const MAX_TOKEN_IMAGE_REDIRECTS = 3;
const TOKEN_IMAGE_HOSTS = new Set([
  "arweave.net",
  "cf-ipfs.com",
  "dweb.link",
  "gateway.pinata.cloud",
  "image.solanatracker.io",
  "ipfs.io",
  "nftstorage.link",
  "pump.fun",
  "pump.mypinata.cloud",
  "shdw-drive.genesysgo.net",
  "tokens.carbium.io",
]);

function isAllowedTokenImageHost(hostname: string): boolean {
  return (
    hostname === "dexscreener.com" ||
    hostname.endsWith(".dexscreener.com") ||
    hostname.endsWith(".pump.fun") ||
    hostname.endsWith(".ipfs.dweb.link") ||
    hostname.endsWith(".ipfs.nftstorage.link") ||
    TOKEN_IMAGE_HOSTS.has(hostname)
  );
}

export function normalizeTokenImageUrl(value: string): URL | null {
  const trimmed = value.trim();
  let candidate = trimmed;

  if (/^ipfs:\/\//i.test(trimmed)) {
    const ipfsPath = trimmed.slice("ipfs://".length).replace(/^ipfs\//i, "");
    if (!ipfsPath) return null;
    candidate = `https://ipfs.io/ipfs/${ipfsPath}`;
  } else if (/^ar:\/\//i.test(trimmed)) {
    const arweavePath = trimmed.slice("ar://".length);
    if (!arweavePath) return null;
    candidate = `https://arweave.net/${arweavePath}`;
  }

  try {
    const url = new URL(candidate);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !isAllowedTokenImageHost(url.hostname)
    ) {
      return null;
    }
    if (
      (url.hostname === "dexscreener.com" ||
        url.hostname.endsWith(".dexscreener.com")) &&
      /^(?:auto|webp|avif)$/i.test(url.searchParams.get("format") ?? "")
    ) {
      url.searchParams.set("format", "png");
    }
    return url;
  } catch {
    return null;
  }
}

async function fetchTokenImage(url: URL): Promise<Response> {
  const redirectStatuses = new Set([301, 302, 303, 307, 308]);
  const fetchOnce = async (): Promise<Response> => {
    let currentUrl = new URL(url);
    for (
      let redirects = 0;
      redirects <= MAX_TOKEN_IMAGE_REDIRECTS;
      redirects += 1
    ) {
      const response = await fetch(currentUrl, {
        signal: AbortSignal.timeout(2500),
        redirect: "manual",
        headers: {
          Accept: "image/png,image/jpeg,image/webp,image/avif,image/gif",
        },
      });
      if (!redirectStatuses.has(response.status)) return response;

      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || redirects === MAX_TOKEN_IMAGE_REDIRECTS) {
        throw new Error("Token image exceeded the redirect limit.");
      }

      const redirectedUrl = normalizeTokenImageUrl(
        new URL(location, currentUrl).href,
      );
      if (!redirectedUrl) {
        throw new Error("Token image redirected to an unsupported host.");
      }
      currentUrl = redirectedUrl;
    }
    throw new Error("Token image exceeded the redirect limit.");
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchOnce();
      if (
        attempt === 0 &&
        (response.status === 429 || response.status >= 500)
      ) {
        await response.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, 120));
        continue;
      }
      return response;
    } catch (error) {
      if (attempt > 0) throw error;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  throw new Error("Token image request failed.");
}

async function readTokenImageWithinLimit(
  response: Response,
): Promise<Buffer | null> {
  if (!response.body) return null;

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_TOKEN_IMAGE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  return totalBytes > 0 ? Buffer.concat(chunks, totalBytes) : null;
}

function imageMatchesContentType(image: Buffer, contentType: string): boolean {
  if (contentType === "image/png") {
    return image.subarray(0, 8).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  }
  if (contentType === "image/jpeg") {
    return image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
  }
  if (contentType === "image/webp") {
    return (
      image.length >= 12 &&
      image.toString("ascii", 0, 4) === "RIFF" &&
      image.toString("ascii", 8, 12) === "WEBP"
    );
  }
  if (contentType === "image/gif") {
    return (
      image.length >= 6 &&
      ["GIF87a", "GIF89a"].includes(image.toString("ascii", 0, 6))
    );
  }
  if (contentType === "image/avif") {
    return (
      image.length >= 12 &&
      image.toString("ascii", 4, 8) === "ftyp" &&
      ["avif", "avis"].includes(image.toString("ascii", 8, 12))
    );
  }
  return false;
}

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
  startTimeSec: number,
  endTimeSec: number,
): PnlChartCandle[] {
  const duration = endTimeSec - startTimeSec;
  if (!Number.isFinite(duration) || duration <= 0) return [];

  const grouped: PnlChartCandle[][] = Array.from(
    { length: PNL_CANDLE_COUNT },
    () => [],
  );

  for (const candle of input) {
    if (
      !Number.isFinite(candle.timeSec) ||
      ![candle.open, candle.high, candle.low, candle.close].every(
        (value) => Number.isFinite(value) && value > 0,
      )
    ) {
      continue;
    }
    if (candle.timeSec < startTimeSec || candle.timeSec > endTimeSec) {
      continue;
    }
    const bucket = Math.min(
      PNL_CANDLE_COUNT - 1,
      Math.floor(
        ((candle.timeSec - startTimeSec) / duration) * PNL_CANDLE_COUNT,
      ),
    );
    grouped[bucket]!.push({
      ...candle,
      high: Math.max(candle.open, candle.high, candle.low, candle.close),
      low: Math.min(candle.open, candle.high, candle.low, candle.close),
    });
  }

  const observed = grouped.flat().sort((a, b) => a.timeSec - b.timeSec);
  if (observed.length === 0) return [];

  let previousClose = observed[0]!.open;
  const candles: PnlChartCandle[] = [];

  for (let index = 0; index < PNL_CANDLE_COUNT; index += 1) {
    const timeSec =
      startTimeSec +
      (duration * (index + 0.5)) / PNL_CANDLE_COUNT;
    const bucketCandles = grouped[index]!.sort(
      (a, b) => a.timeSec - b.timeSec,
    );
    if (bucketCandles.length > 0) {
      const first = bucketCandles[0]!;
      const last = bucketCandles[bucketCandles.length - 1]!;
      const aggregate = {
        timeSec,
        open: first.open,
        high: Math.max(...bucketCandles.map((candle) => candle.high)),
        low: Math.min(...bucketCandles.map((candle) => candle.low)),
        close: last.close,
      };
      candles.push(aggregate);
      previousClose = aggregate.close;
    } else {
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
  startTimeSec: number,
  endTimeSec: number,
): string {
  const candles = normalizePnlCandles(input, startTimeSec, endTimeSec);
  if (candles.length !== PNL_CANDLE_COUNT) return "";

  const plotLeft = 56;
  const plotTop = 132;
  const plotWidth = 610;
  const plotHeight = 410;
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
  const bodyWidth = Math.min(12, slotWidth * 0.74);
  const candleMarkup = candles
    .map((candle, index) => {
      const centerX = plotLeft + slotWidth * (index + 0.5);
      const highY = yFor(candle.high);
      const lowY = yFor(candle.low);
      const openY = yFor(candle.open);
      const closeY = yFor(candle.close);
      const top = Math.min(openY, closeY);
      const bodyHeight = Math.max(4, Math.abs(closeY - openY));
      const color = candle.close >= candle.open ? "#00c951" : "#fa2a36";
      return `<line x1="${centerX.toFixed(1)}" y1="${highY.toFixed(1)}" x2="${centerX.toFixed(1)}" y2="${lowY.toFixed(1)}" stroke="${color}" stroke-width="2.4" stroke-linecap="round" /><rect x="${(centerX - bodyWidth / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bodyWidth.toFixed(1)}" height="${bodyHeight.toFixed(1)}" rx="4" fill="${color}" />`;
    })
    .join("");

  return `<g aria-label="${PNL_CANDLE_COUNT} all-time market-cap candles">${candleMarkup}</g>`;
}

async function getPnlBackgroundDataUri(): Promise<string> {
  pnlBackgroundPromise ??= readBackgroundDataUri(pnlBackgroundPath);
  return pnlBackgroundPromise;
}

async function getEarningsBackgroundDataUri(): Promise<string> {
  earningsBackgroundPromise ??= readBackgroundDataUri(earningsBackgroundPath);
  return earningsBackgroundPromise;
}

async function readBackgroundDataUri(path: string): Promise<string> {
  return readFile(path).then((image) => {
    if (image.length === 0) {
      throw new Error(`Card background is empty: ${path}`);
    }
    return `data:image/jpeg;base64,${image.toString("base64")}`;
  });
}

async function getTokenAvatarDataUri(
  data: PnlCardData,
): Promise<string | null> {
  const inlineData = data.tokenAvatarDataUri?.trim();
  if (
    inlineData &&
    inlineData.length <= MAX_TOKEN_IMAGE_BYTES * 2 &&
    /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(inlineData)
  ) {
    return inlineData;
  }

  const imageUrls: URL[] = [];
  for (const rawUrl of [data.tokenImageUrl, data.tokenFallbackImageUrl]) {
    if (!rawUrl) continue;
    const normalized = normalizeTokenImageUrl(rawUrl);
    if (normalized) {
      imageUrls.push(normalized);
    } else {
      let imageHost = "invalid";
      try {
        imageHost = new URL(rawUrl).hostname || imageHost;
      } catch {
        // Keep the invalid marker for malformed URLs.
      }
      logger.warn(
        { tokenSymbol: data.tokenSymbol, imageHost },
        "Skipped unsupported PnL token image URL",
      );
    }
  }

  const mint = data.tokenMint?.trim() ?? "";
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
    imageUrls.push(
      new URL(`https://tokens.carbium.io/img/${encodeURIComponent(mint)}`),
    );
  }

  const seenImageUrls = new Set<string>();
  for (const url of imageUrls) {
    if (seenImageUrls.has(url.href)) continue;
    seenImageUrls.add(url.href);

    try {
      const response = await fetchTokenImage(url);
      if (!response.ok) {
        logger.warn(
          {
            tokenSymbol: data.tokenSymbol,
            imageHost: url.hostname,
            status: response.status,
          },
          "PnL token image request failed",
        );
        continue;
      }
      const contentType = response.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();
      if (
        !contentType ||
        ![
          "image/png",
          "image/jpeg",
          "image/webp",
          "image/avif",
          "image/gif",
        ].includes(contentType)
      ) {
        logger.warn(
          {
            tokenSymbol: data.tokenSymbol,
            imageHost: url.hostname,
            contentType,
          },
          "PnL token image returned an unsupported content type",
        );
        continue;
      }
      const declaredLength = Number(
        response.headers.get("content-length") ?? 0,
      );
      if (declaredLength > MAX_TOKEN_IMAGE_BYTES) {
        logger.warn(
          { tokenSymbol: data.tokenSymbol, imageHost: url.hostname, declaredLength },
          "PnL token image exceeded the size limit",
        );
        continue;
      }

      const image = await readTokenImageWithinLimit(response);
      if (!image) {
        logger.warn(
          { tokenSymbol: data.tokenSymbol, imageHost: url.hostname },
          "PnL token image was empty or exceeded the size limit",
        );
        continue;
      }
      if (!imageMatchesContentType(image, contentType)) {
        logger.warn(
          {
            tokenSymbol: data.tokenSymbol,
            imageHost: url.hostname,
            contentType,
          },
          "PnL token image data did not match its content type",
        );
        continue;
      }
      const png = await normalizeImageToPng(
        image,
        contentType,
        MAX_TOKEN_IMAGE_BYTES,
      );
      if (!png) {
        logger.warn(
          {
            tokenSymbol: data.tokenSymbol,
            imageHost: url.hostname,
            contentType,
          },
          "PnL token image could not be normalized",
        );
        continue;
      }
      return `data:image/png;base64,${png.toString("base64")}`;
    } catch {
      logger.warn(
        { tokenSymbol: data.tokenSymbol, imageHost: url.hostname },
        "PnL token image could not be loaded",
      );
    }
  }

  return null;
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
  const callLineMarkup = `<tspan fill="#f2f4f7">${escapeXml(`${trackingLabel} at `)}</tspan><tspan fill="url(#metallicInline)" style="fill:url(#metallicInline)">${escapeXml(data.entryMarketCap)}</tspan><tspan fill="#f2f4f7">${escapeXml(` | ${data.callAge}`)}</tspan>`;
  const callLineSize = Math.min(
    30,
    Math.max(19, Math.floor(700 / Math.max(24, callLine.length * 0.62))),
  );
  const peakLabel = data.peakLabel ?? "Peak";
  const currentAndPeak = `Current ${data.currentMarketCap} | ${peakLabel} ${data.peakMarketCap}`;
  const currentAndPeakSize = Math.min(
    23,
    Math.max(15, Math.floor(700 / Math.max(30, currentAndPeak.length * 0.64))),
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
  <defs>
    <linearGradient id="rightShade" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#0b0d10" stop-opacity="0" />
      <stop offset=".34" stop-color="#111318" stop-opacity=".36" />
      <stop offset="1" stop-color="#111318" stop-opacity=".78" />
    </linearGradient>
    <linearGradient id="metallicInline" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffffff" />
      <stop offset=".35" stop-color="#cfd6de" />
      <stop offset=".65" stop-color="#f4f6f9" />
      <stop offset="1" stop-color="#9ca5b0" />
    </linearGradient>
    <clipPath id="callerAvatarClip">
      <circle cx="${callerAvatarCenterX}" cy="536" r="22" />
    </clipPath>
    <clipPath id="tokenAvatarClip">
      <rect x="565" y="11" width="70" height="70" rx="5" />
    </clipPath>
    <style>
      text { font-family: "DynaPuff", "DejaVu Sans", Arial, sans-serif; font-weight: 700; }
      .outlined { paint-order: stroke; stroke: #14161a; stroke-width: 3px; stroke-linejoin: round; }
      .heroMultiplier { paint-order: stroke fill; stroke: #22262c; stroke-width: 4px; stroke-linejoin: round; }
    </style>
  </defs>
  <image href="${backgroundDataUri}" x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" preserveAspectRatio="xMidYMid slice" />
  <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#0c0e12" opacity=".12" />
  <rect x="330" y="0" width="870" height="${CARD_HEIGHT}" fill="url(#rightShade)" />
  <rect x="562" y="8" width="76" height="76" rx="8" fill="#16181d" stroke="url(#metallicInline)" stroke-width="3" />
  ${tokenAvatarDataUri
    ? `<image href="${tokenAvatarDataUri}" x="565" y="11" width="70" height="70" preserveAspectRatio="xMidYMid meet" clip-path="url(#tokenAvatarClip)" />`
    : `<text x="600" y="54" text-anchor="middle" fill="#ffffff" font-size="24" class="outlined">${safeTokenInitials}</text>`}
  <text x="1116" y="132" text-anchor="end" fill="#ffffff" font-size="${titleSize}" class="outlined">${tokenName}</text>
  <text x="1114" y="178" text-anchor="end" fill="#ffffff" font-size="25" letter-spacing="3" class="outlined">$${tokenSymbol}</text>
  <text x="1114" y="344" text-anchor="end" fill="#ffffff" font-size="${heroSize}" letter-spacing="-3" class="heroMultiplier">${safeHeroMultiplier}</text>
  <text x="1110" y="411" text-anchor="end" fill="#f2f4f7" font-size="${callLineSize}" class="outlined">${callLineMarkup}</text>
  <text x="1110" y="458" text-anchor="end" fill="#ffffff" font-size="${currentAndPeakSize}" class="outlined">${escapeXml(currentAndPeak)}</text>
  <line x1="680" y1="482" x2="1110" y2="482" stroke="url(#metallicInline)" stroke-opacity=".68" stroke-width="2" />
  <circle cx="${callerAvatarCenterX}" cy="536" r="24" fill="#16181d" stroke="url(#metallicInline)" stroke-width="2" />
  ${callerAvatarDataUri
    ? `<image href="${callerAvatarDataUri}" x="${callerAvatarX}" y="514" width="44" height="44" preserveAspectRatio="xMidYMid slice" clip-path="url(#callerAvatarClip)" />`
    : `<text x="${callerAvatarCenterX}" y="544" text-anchor="middle" fill="#ffffff" font-size="22" class="outlined">${escapeXml(caller.slice(1, 2).toUpperCase() || "?")}</text>`}
  <text x="${callerTextX}" y="548" fill="#ffffff" font-size="${callerFontSize}" class="outlined">${caller}</text>
  <text x="60" y="621" text-anchor="start" fill="#ffffff" font-size="20" class="outlined">Get paid to call coins on solana for FREE!</text>
  <g transform="translate(1010 603) scale(.78)" fill="#f2f4f7">
    <path d="M18.901 1.153h3.68l-8.04 9.19 9.46 12.504h-7.406l-5.8-7.584-6.634 7.584H.48l8.6-9.83L.004 1.153H7.6l5.243 6.932zm-1.29 19.49h2.04L6.27 3.24H4.08z" />
  </g>
  <text x="1033" y="621" text-anchor="start" fill="#f2f4f7" font-size="18" class="outlined">@scannybot</text>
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

function buildEarningsCardSvg(
  data: EarningsCardData,
  backgroundDataUri: string,
): string {
  if (!Number.isFinite(data.amountUsd) || data.amountUsd < 0) {
    throw new Error("Earnings card amount must be a finite, non-negative USD value.");
  }
  const amount = `$${data.amountUsd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
  const amountFontSize = Math.min(
    142,
    Math.max(76, Math.floor(700 / Math.max(4, amount.length * 0.62))),
  );
  const headline = data.isTotal
    ? "TOTAL EARNED"
    : `ON ${formatEarningsDate(data.paidAt)}, YOU EARNED`;
  const recipientName = data.recipientName?.trim() ?? "";
  const recipientInitial = escapeXml(
    Array.from(recipientName.replace(/[^a-z0-9]/gi, "").toUpperCase())
      .slice(0, 1)
      .join("") || "?",
  );
  const recipientAvatarDataUri =
    data.recipientAvatarDataUri &&
    data.recipientAvatarDataUri.length <= MAX_CALLER_AVATAR_BYTES * 2 &&
    /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(
      data.recipientAvatarDataUri,
    )
      ? data.recipientAvatarDataUri
      : null;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
  <defs>
    <linearGradient id="earningsRightShade" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#0b0d10" stop-opacity="0" />
      <stop offset=".34" stop-color="#111318" stop-opacity=".36" />
      <stop offset="1" stop-color="#111318" stop-opacity=".78" />
    </linearGradient>
    <clipPath id="earningsRecipientAvatarClip">
      <circle cx="142" cy="548" r="42" />
    </clipPath>
    <style>
      text { font-family: "DynaPuff", "DejaVu Sans", Arial, sans-serif; font-weight: 700; }
      .outlined { paint-order: stroke; stroke: #14161a; stroke-width: 3px; stroke-linejoin: round; }
      .earnedAmount { paint-order: stroke fill; stroke: #14351f; stroke-width: 5px; stroke-linejoin: round; }
    </style>
  </defs>
  <image href="${backgroundDataUri}" x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" preserveAspectRatio="xMidYMid slice" />
  <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#0c0e12" opacity=".10" />
  <rect x="330" y="0" width="870" height="${CARD_HEIGHT}" fill="url(#earningsRightShade)" />
  <circle cx="142" cy="548" r="45" fill="#16181d" stroke="#f2f4f7" stroke-opacity=".75" stroke-width="3" />
  ${
    recipientAvatarDataUri
      ? `<image href="${recipientAvatarDataUri}" x="100" y="506" width="84" height="84" preserveAspectRatio="xMidYMid slice" clip-path="url(#earningsRecipientAvatarClip)" />`
      : `<text x="142" y="558" text-anchor="middle" fill="#ffffff" font-size="34" class="outlined">${recipientInitial}</text>`
  }
  <text x="1140" y="217" text-anchor="end" fill="#f2f4f7" font-size="34" letter-spacing="1" class="outlined">${escapeXml(headline)}</text>
  <text x="1140" y="390" text-anchor="end" fill="#57f08a" font-size="${amountFontSize}" letter-spacing="-2" class="earnedAmount">${escapeXml(amount)}</text>
  <g transform="translate(812 600) scale(.9)" fill="#f2f4f7">
    <path d="M18.901 1.153h3.68l-8.04 9.19 9.46 12.504h-7.406l-5.8-7.584-6.634 7.584H.48l8.6-9.83L.004 1.153H7.6l5.243 6.932zm-1.29 19.49h2.04L6.27 3.24H4.08z" />
  </g>
  <text x="842" y="621" text-anchor="start" fill="#f2f4f7" font-size="20" class="outlined">@scannybot CALLER REWARDS</text>
  </svg>`;
}

function formatEarningsDate(value: Date | string | undefined): string {
  if (!value) return "DATE UNAVAILABLE";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "DATE UNAVAILABLE";
  return new Intl.DateTimeFormat("en-US", {
    month: "2-digit",
    day: "2-digit",
    year: "2-digit",
    timeZone: "UTC",
  }).format(date);
}

export async function generateEarningsCardImage(
  data: EarningsCardData,
): Promise<Buffer> {
  const backgroundDataUri = await getEarningsBackgroundDataUri();
  const svg = buildEarningsCardSvg(data, backgroundDataUri);
  return new Resvg(svg, {
    fitTo: { mode: "width", value: CARD_WIDTH },
    font: {
      loadSystemFonts: true,
      fontFiles: [pnlFontPath],
      defaultFontFamily: "DynaPuff",
    },
  }).render().asPng();
}
