import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type EarningsSharePlatform = "Discord" | "Telegram";

export interface EarningsCardSharePayload {
  amountUsd: number;
  paidAt: string;
}

export interface PnlShareDetails {
  symbol: string;
  action: "called" | "scanned";
  entryMarketCap: string;
  currentMarketCap: string;
  currentMultiplier: number;
  returnPct: string;
}

interface SignedEarningsCardSharePayload extends EarningsCardSharePayload {
  version: 1;
  nonce: string;
}

function getSigningSecret(): string {
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
  }
  return secret;
}

function signPayload(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createEarningsCardShareToken(
  amountUsd: number,
  paidAt: Date | string,
): string {
  if (!Number.isFinite(amountUsd) || amountUsd < 0) {
    throw new Error("Earnings card amount must be a finite, non-negative USD value.");
  }
  const date = paidAt instanceof Date ? paidAt : new Date(paidAt);
  if (Number.isNaN(date.getTime())) {
    throw new Error("Earnings card date must be valid.");
  }

  const payload: SignedEarningsCardSharePayload = {
    version: 1,
    amountUsd,
    paidAt: date.toISOString(),
    nonce: randomBytes(12).toString("base64url"),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encodedPayload}.${signPayload(encodedPayload, getSigningSecret())}`;
}

export function verifyEarningsCardShareToken(
  token: string,
): EarningsCardSharePayload | null {
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32 || token.length > 1024) return null;

  const [encodedPayload, providedSignature, extra] = token.split(".");
  if (
    !encodedPayload ||
    !providedSignature ||
    extra !== undefined ||
    !/^[A-Za-z0-9_-]+$/.test(encodedPayload) ||
    !/^[A-Za-z0-9_-]+$/.test(providedSignature)
  ) {
    return null;
  }

  const expectedSignature = Buffer.from(
    signPayload(encodedPayload, secret),
    "base64url",
  );
  const actualSignature = Buffer.from(providedSignature, "base64url");
  if (
    expectedSignature.length !== actualSignature.length ||
    !timingSafeEqual(expectedSignature, actualSignature)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as Partial<SignedEarningsCardSharePayload>;
    const paidAt =
      typeof payload.paidAt === "string" ? new Date(payload.paidAt) : null;
    if (
      payload.version !== 1 ||
      typeof payload.amountUsd !== "number" ||
      !Number.isFinite(payload.amountUsd) ||
      payload.amountUsd < 0 ||
      !paidAt ||
      Number.isNaN(paidAt.getTime()) ||
      typeof payload.nonce !== "string" ||
      payload.nonce.length < 8
    ) {
      return null;
    }
    return { amountUsd: payload.amountUsd, paidAt: paidAt.toISOString() };
  } catch {
    return null;
  }
}

export function createEarningsCardPreviewUrl(
  amountUsd: number,
  paidAt: Date | string,
  publicBaseUrl: string | undefined = process.env["SCANNY_PUBLIC_URL"],
): string | null {
  if (!publicBaseUrl) return null;
  const base = new URL(publicBaseUrl);
  if (
    base.protocol !== "https:" ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    base.username ||
    base.password
  ) {
    throw new Error("SCANNY_PUBLIC_URL must be an HTTPS origin without a path.");
  }
  const token = createEarningsCardShareToken(amountUsd, paidAt);
  return new URL(`/api/share/earnings/${token}`, base).toString();
}

export function formatEarningsShareText(
  amountUsd: number,
  platform: EarningsSharePlatform,
): string {
  const amount = amountUsd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `I just earned $${amount} calling coins on ${platform} via @ScannyBot!`;
}

export function formatPnlShareText(details: PnlShareDetails): string {
  const symbol =
    details.symbol.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 20) || "coin";
  const entryMarketCap =
    details.entryMarketCap.replace(/[^$0-9.,KMB]/gi, "").slice(0, 24) || "N/A";
  const currentMarketCap =
    details.currentMarketCap.replace(/[^$0-9.,KMB]/gi, "").slice(0, 24) ||
    "N/A";
  const returnPct =
    details.returnPct.replace(/[^0-9.+%-]/g, "").slice(0, 16) || "N/A";
  const multiplier = Number.isFinite(details.currentMultiplier)
    ? `${details.currentMultiplier.toFixed(2)}x`
    : "N/A";

  return `I just ${details.action} $${symbol} at ${entryMarketCap} MC. Now ${currentMarketCap} MC (${multiplier} from entry, ${returnPct}).`;
}

export function createXIntentUrl(text: string, previewUrl?: string): string {
  const url = new URL("https://x.com/intent/tweet");
  url.searchParams.set("text", text);
  if (previewUrl) url.searchParams.set("url", previewUrl);
  return url.toString();
}

export function createEarningsShareUrl(
  amountUsd: number,
  platform: EarningsSharePlatform,
  previewUrl: string,
): string {
  return createXIntentUrl(
    formatEarningsShareText(amountUsd, platform),
    previewUrl,
  );
}
