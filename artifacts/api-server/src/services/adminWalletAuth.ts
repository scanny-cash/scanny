import {
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifyEd25519,
} from "node:crypto";
import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from "express";

export const ADMIN_SESSION_COOKIE = "scanny_admin_session";
export const ADMIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export interface AdminChallenge {
  nonce: string;
  message: string;
  expiresAt: Date;
}

export function createAdminChallenge(
  walletAddress: string,
  origin: string,
  now = Date.now(),
): AdminChallenge {
  const nonce = randomBytes(24).toString("base64url");
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ADMIN_CHALLENGE_TTL_MS);
  const message = [
    "Scanny Admin Sign-In",
    `Domain: ${new URL(origin).host}`,
    `Wallet: ${walletAddress}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
  ].join("\n");

  return { nonce, message, expiresAt };
}

export function isValidSolanaPublicKey(address: string): boolean {
  if (address.length < 32 || address.length > 44) return false;
  const decoded = decodeBase58(address);
  return decoded !== null && decoded.length === 32;
}

export function isAdminWalletAllowed(address: string): boolean {
  if (!isValidSolanaPublicKey(address)) return false;
  const allowlist = (process.env["ADMIN_WALLET_ALLOWLIST"] ?? "")
    .split(/[,\n]/)
    .map((value) => value.trim())
    .filter(Boolean);
  return allowlist.includes(address);
}

export function verifyAdminWalletSignature(
  walletAddress: string,
  message: string,
  signature: number[],
): boolean {
  if (!isValidSolanaPublicKey(walletAddress)) return false;
  if (
    !Array.isArray(signature) ||
    signature.length !== 64 ||
    signature.some(
      (byte) => !Number.isInteger(byte) || byte < 0 || byte > 255,
    )
  ) {
    return false;
  }

  try {
    const publicKeyBytes = decodeBase58(walletAddress);
    if (!publicKeyBytes || publicKeyBytes.length !== 32) return false;
    const publicKey = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, publicKeyBytes]),
      format: "der",
      type: "spki",
    });
    return verifyEd25519(
      null,
      Buffer.from(message, "utf8"),
      publicKey,
      Buffer.from(signature),
    );
  } catch {
    return false;
  }
}

export function createAdminSessionToken(
  walletAddress: string,
  now = Date.now(),
): string | null {
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) return null;
  const payload = Buffer.from(
    JSON.stringify({
      walletAddress,
      expiresAt: now + ADMIN_SESSION_TTL_MS,
    }),
  ).toString("base64url");
  const signature = signSessionPayload(payload, secret);
  return `${payload}.${signature}`;
}

export function getAdminWalletFromToken(
  token: string | undefined,
  now = Date.now(),
): string | null {
  if (!token) return null;
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) return null;

  const [payload, providedSignature, extra] = token.split(".");
  if (!payload || !providedSignature || extra !== undefined) return null;

  const expected = Buffer.from(signSessionPayload(payload, secret));
  const provided = Buffer.from(providedSignature);
  if (
    expected.length !== provided.length ||
    !timingSafeEqual(expected, provided)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as { walletAddress?: unknown; expiresAt?: unknown };
    if (
      typeof parsed.walletAddress !== "string" ||
      typeof parsed.expiresAt !== "number" ||
      parsed.expiresAt <= now ||
      !isAdminWalletAllowed(parsed.walletAddress)
    ) {
      return null;
    }
    return parsed.walletAddress;
  } catch {
    return null;
  }
}

export function getAdminWalletFromRequest(req: Request): string | null {
  const token = getCookie(req, ADMIN_SESSION_COOKIE);
  return getAdminWalletFromToken(token);
}

export function setAdminSessionCookie(
  res: Response,
  req: Request,
  walletAddress: string,
): boolean {
  const token = createAdminSessionToken(walletAddress);
  if (!token) return false;

  const forwardedProto = req
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  const secure =
    (forwardedProto || req.protocol).toLowerCase() === "https" ||
    process.env["NODE_ENV"] === "production";

  res.cookie(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: "strict",
    maxAge: ADMIN_SESSION_TTL_MS,
    path: "/",
  });
  return true;
}

export function clearAdminSessionCookie(res: Response, req: Request): void {
  const forwardedProto = req
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  const secure =
    (forwardedProto || req.protocol).toLowerCase() === "https" ||
    process.env["NODE_ENV"] === "production";

  res.clearCookie(ADMIN_SESSION_COOKIE, {
    httpOnly: true,
    secure,
    sameSite: "strict",
    path: "/",
  });
}

export const requireAdminWallet: RequestHandler = (
  req,
  res,
  next: NextFunction,
) => {
  res.setHeader("Cache-Control", "private, no-store");
  const walletAddress = getAdminWalletFromRequest(req);
  if (!walletAddress) {
    res.status(401).json({ error: "Admin wallet authentication required" });
    return;
  }
  res.locals.adminWalletAddress = walletAddress;
  next();
};

export const requireSameOrigin: RequestHandler = (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!getTrustedAdminOrigin(req)) {
    res.status(403).json({ error: "Request origin is not allowed" });
    return;
  }
  next();
};

export function getTrustedAdminOrigin(req: Request): string | null {
  const header = req.get("origin");
  if (!header) return null;

  let origin: URL;
  try {
    origin = new URL(header);
  } catch {
    return null;
  }
  if (origin.protocol !== "https:" && !isLoopbackHost(origin.hostname)) {
    return null;
  }

  const configuredHosts = [
    req.get("host"),
    req.get("x-forwarded-host"),
    process.env["REPLIT_DEV_DOMAIN"],
    ...(process.env["REPLIT_DOMAINS"] ?? "").split(","),
  ]
    .flatMap((value) => (value ?? "").split(","))
    .map((value) => {
      const trimmed = value.trim();
      if (!trimmed) return null;
      try {
        return new URL(
          trimmed.includes("://") ? trimmed : `https://${trimmed}`,
        ).host.toLowerCase();
      } catch {
        return null;
      }
    })
    .filter((value): value is string => Boolean(value));

  if (!configuredHosts.includes(origin.host.toLowerCase())) {
    return null;
  }
  return origin.origin;
}

export function getAdminWalletFromLocals(res: Response): string | null {
  const walletAddress = res.locals.adminWalletAddress;
  return typeof walletAddress === "string" ? walletAddress : null;
}

function signSessionPayload(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function decodeBase58(value: string): Buffer | null {
  if (!value || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return null;
  let integer = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return null;
    integer = integer * 58n + BigInt(digit);
  }

  const bytes: number[] = [];
  while (integer > 0n) {
    bytes.unshift(Number(integer & 0xffn));
    integer >>= 8n;
  }

  const leadingZeroBytes = value.match(/^1+/)?.[0].length ?? 0;
  return Buffer.from([...Array(leadingZeroBytes).fill(0), ...bytes]);
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}
