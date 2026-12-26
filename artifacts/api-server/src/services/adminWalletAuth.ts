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
const ADMIN_SESSION_TTL_MS = 60 * 60 * 1000;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * team   - Scanny Discord team members and allowlisted wallets: full admin.
 * owner  - Discord server owners whose server has the bot installed: manage
 *          their installs (which servers the bot is in, future feature flags).
 * viewer - any other wallet: read-only board.
 */
export type AdminRole = "team" | "owner" | "viewer";

export interface AdminSession {
  walletAddress: string | null;
  discordUserId: string | null;
  discordUsername: string | null;
  role: AdminRole;
  /** Discord guild IDs the session user owns where the bot is installed. */
  guildIds: string[];
  /** Discord guild IDs the session user is a member of where the bot is installed. */
  memberGuildIds: string[];
  expiresAt: number;
}

export interface AdminSessionInput {
  walletAddress?: string | null;
  discordUserId?: string | null;
  discordUsername?: string | null;
  role?: AdminRole;
  guildIds?: string[];
  memberGuildIds?: string[];
}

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
  if (isVaultOnlyMode()) return address === process.env["VAULT_WALLET_ADDRESS"];
  const allowlist = (process.env["ADMIN_WALLET_ALLOWLIST"] ?? "")
    .split(/[,\n]/)
    .map((value) => value.trim())
    .filter(Boolean);
  return allowlist.includes(address);
}

export function isVaultOnlyMode(): boolean {
  return process.env["ADMIN_VAULT_ONLY"] === "true";
}

// An explicitly configured team login adds a second identity path without
// relaxing the wallet allowlist or accepting ordinary server-owner sessions.
export function discordTeamOrigin() {
  const raw = process.env["ADMIN_DISCORD_TEAM_ORIGIN"];
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.origin === raw ? raw : null;
  } catch { return null; }
}

function allowedIdentity(input: AdminSessionInput) {
  if (input.discordUserId && discordTeamOrigin()) {
    return !input.walletAddress && input.role === "team";
  }
  return !isVaultOnlyMode() || (!!input.walletAddress && isVaultWallet(input.walletAddress));
}

export function isVaultWallet(address: string): boolean {
  return isVaultOnlyMode() && isValidSolanaPublicKey(address) &&
    address === process.env["VAULT_WALLET_ADDRESS"];
}

/** The role a wallet gets just for proving its key. */
export function roleForWallet(address: string | null | undefined): AdminRole {
  if (address && isAdminWalletAllowed(address)) return "team";
  return "viewer";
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

/**
 * Create a signed session token. Pass a wallet string for the wallet sign-in
 * path (role is derived from ADMIN_WALLET_ALLOWLIST) or a full session object
 * for Discord sign-in (which carries team/owner identity and no wallet).
 */
export function createAdminSessionToken(
  session: string | AdminSessionInput,
  now = Date.now(),
): string | null {
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) return null;
  const input: AdminSessionInput =
    typeof session === "string" ? { walletAddress: session } : session;
  if (!allowedIdentity(input)) return null;
  const payload = Buffer.from(
    JSON.stringify({
      v: 2,
      walletAddress: input.walletAddress ?? null,
      discordUserId: input.discordUserId ?? null,
      discordUsername: input.discordUsername ?? null,
      role: input.role ?? roleForWallet(input.walletAddress),
      guildIds: input.guildIds ?? [],
      memberGuildIds: input.memberGuildIds ?? [],
      expiresAt: now + ADMIN_SESSION_TTL_MS,
    }),
  ).toString("base64url");
  const signature = signSessionPayload(payload, secret);
  return `${payload}.${signature}`;
}

export function getAdminSessionFromToken(
  token: string | undefined,
  now = Date.now(),
): AdminSession | null {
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
    ) as {
      walletAddress?: unknown;
      discordUserId?: unknown;
      discordUsername?: unknown;
      role?: unknown;
      guildIds?: unknown;
      memberGuildIds?: unknown;
      expiresAt?: unknown;
    };
    if (typeof parsed.expiresAt !== "number" || parsed.expiresAt <= now) {
      return null;
    }
    const walletAddress =
      typeof parsed.walletAddress === "string" ? parsed.walletAddress : null;
    if (walletAddress && !isValidSolanaPublicKey(walletAddress)) return null;
    const discordUserId =
      typeof parsed.discordUserId === "string" ? parsed.discordUserId : null;
    const discordUsername =
      typeof parsed.discordUsername === "string" ? parsed.discordUsername : null;
    const storedRole: AdminRole =
      parsed.role === "team" || parsed.role === "owner" || parsed.role === "viewer"
        ? parsed.role
        : "viewer";
    if (!walletAddress && !discordUserId) return null;
    // An allowlisted wallet is always team, even on an older session token.
    const role: AdminRole =
      walletAddress && isAdminWalletAllowed(walletAddress)
        ? "team"
        : storedRole;
    if (!allowedIdentity({ walletAddress, discordUserId, role })) return null;
    const stringList = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : [];
    return {
      walletAddress,
      discordUserId,
      discordUsername,
      role,
      guildIds: stringList(parsed.guildIds),
      memberGuildIds: stringList(parsed.memberGuildIds),
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

export function getAdminWalletFromToken(
  token: string | undefined,
  now = Date.now(),
): string | null {
  return getAdminSessionFromToken(token, now)?.walletAddress ?? null;
}

export function getAdminSessionFromRequest(req: Request): AdminSession | null {
  const token = getCookie(req, ADMIN_SESSION_COOKIE);
  return getAdminSessionFromToken(token);
}

export function getAdminWalletFromRequest(req: Request): string | null {
  return getAdminSessionFromRequest(req)?.walletAddress ?? null;
}

/** The actor label recorded in audit trails for the current session. */
export function getAdminActor(
  session: AdminSession | null | undefined,
): string | null {
  if (!session) return null;
  if (session.walletAddress) return session.walletAddress;
  if (session.discordUserId) {
    return `discord:${session.discordUsername ?? session.discordUserId}`;
  }
  return null;
}

export function setAdminSessionCookie(
  res: Response,
  req: Request,
  session: string | AdminSessionInput,
): boolean {
  const token = createAdminSessionToken(session);
  if (!token) return false;
  res.cookie(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isSecureRequest(req),
    sameSite: "strict",
    maxAge: ADMIN_SESSION_TTL_MS,
    path: "/",
  });
  return true;
}

export function clearAdminSessionCookie(res: Response, req: Request): void {
  res.clearCookie(ADMIN_SESSION_COOKIE, {
    httpOnly: true,
    secure: isSecureRequest(req),
    sameSite: "strict",
    path: "/",
  });
}

function isSecureRequest(req: Request): boolean {
  const forwardedProto = req
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  return (
    (forwardedProto || req.protocol).toLowerCase() === "https" ||
    process.env["NODE_ENV"] === "production"
  );
}

/** Any signed-in session (viewer, owner or team). */
export const requireAdminWallet: RequestHandler = (
  req,
  res,
  next: NextFunction,
) => {
  res.setHeader("Cache-Control", "private, no-store");
  const session = getAdminSessionFromRequest(req);
  if (!session) {
    res.status(401).json({ error: "Admin wallet authentication required" });
    return;
  }
  res.locals.adminSession = session;
  if (session.walletAddress) res.locals.adminWalletAddress = session.walletAddress;
  next();
};

/** Machine-only read access for the team dataset; never enables other admin routes. */
export function hasTradingDatasetBearer(req: Request): boolean {
  return matchesMachineToken(req, process.env["TRADING_DATASET_EXPORT_TOKEN"]);
}

export function hasRewardRecipientBearer(req: Request): boolean {
  return matchesMachineToken(req, process.env["REWARD_RECIPIENT_TOKEN"]);
}

function matchesMachineToken(req: Request, configured: string | undefined): boolean {
  const candidate = /^Bearer ([!-~]{32,256})$/.exec(req.get("authorization") ?? "")?.[1];
  if (!configured || configured.length < 32 || !candidate) return false;
  const expected = Buffer.from(configured);
  const actual = Buffer.from(candidate);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** A signed-in session with one of the given roles. */
export function requireAdminRole(...roles: AdminRole[]): RequestHandler {
  return (req, res, next) => {
    requireAdminWallet(req, res, () => {
      const session = res.locals.adminSession as AdminSession | undefined;
      if (!session || !roles.includes(session.role)) {
        res.status(403).json({ error: "Admin access required" });
        return;
      }
      next();
    });
  };
}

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

  const configuredOrigins = process.env["ADMIN_ALLOWED_ORIGINS"];
  if (configuredOrigins) {
    const allowed = configuredOrigins.split(",").map((value) => value.trim()).filter(Boolean);
    if (!allowed.includes(origin.origin) || req.get("host")?.toLowerCase() !== origin.host.toLowerCase()) {
      return null;
    }
    return origin.origin;
  }

  const configuredHosts = [
    req.get("host"),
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

/** Public origin of the current request, used to build the Discord redirect URI. */
export function getRequestOrigin(req: Request): string | null {
  const forwardedProto = req
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const host = (req.get("x-forwarded-host") ?? req.get("host") ?? "")
    .split(",")[0]
    ?.trim()
    .toLowerCase();
  if (!host) return null;
  const proto = forwardedProto || req.protocol.toLowerCase();
  if (proto !== "https" && !isLoopbackHost(host.split(":")[0] ?? "")) {
    return null;
  }
  return `${proto}://${host}`;
}

export function getAdminWalletFromLocals(res: Response): string | null {
  const walletAddress = res.locals.adminWalletAddress;
  return typeof walletAddress === "string" ? walletAddress : null;
}

export function getAdminSessionFromLocals(res: Response): AdminSession | null {
  const session = res.locals.adminSession;
  return session && typeof session === "object"
    ? (session as AdminSession)
    : null;
}

function signSessionPayload(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function getCookie(req: Request, name: string): string | undefined {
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

export function decodeBase58(value: string): Buffer | null {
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
