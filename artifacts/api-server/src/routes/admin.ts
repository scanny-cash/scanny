import { Router, type IRouter } from "express";
import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  adminAuthChallengesTable,
  callsTable,
  callerPayoutsTable,
  callersTable,
  certificationAuditLogTable,
  tokenScansTable,
} from "@workspace/db/schema";
import {
  ADMIN_CHALLENGE_TTL_MS,
  clearAdminSessionCookie,
  createAdminChallenge,
  getAdminWalletFromRequest,
  getTrustedAdminOrigin,
  isAdminWalletAllowed,
  isValidSolanaPublicKey,
  requireAdminWallet,
  requireSameOrigin,
  setAdminSessionCookie,
  verifyAdminWalletSignature,
} from "../services/adminWalletAuth";
import {
  evaluateCallerCertification,
  getFullLeaderboard,
} from "../services/certificationEngine";

const router: IRouter = Router();

router.use("/admin", (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

router.post(
  "/admin/auth/challenge",
  requireSameOrigin,
  async (req, res): Promise<void> => {
    const walletAddress = req.body?.walletAddress;
    if (
      typeof walletAddress !== "string" ||
      !isValidSolanaPublicKey(walletAddress)
    ) {
      res.status(400).json({ error: "A valid Solana wallet address is required" });
      return;
    }
    if (!isAdminWalletAllowed(walletAddress)) {
      res.status(403).json({ error: "This wallet is not authorized for admin access" });
      return;
    }
    if ((process.env["SESSION_SECRET"]?.length ?? 0) < 32) {
      res.status(503).json({ error: "Admin sessions are not configured" });
      return;
    }

    const origin = getTrustedAdminOrigin(req);
    if (!origin) {
      res.status(403).json({ error: "Request origin is not allowed" });
      return;
    }

    const now = new Date();
    await db
      .delete(adminAuthChallengesTable)
      .where(lt(adminAuthChallengesTable.expiresAt, now));
    await db
      .delete(adminAuthChallengesTable)
      .where(
        and(
          eq(adminAuthChallengesTable.walletAddress, walletAddress),
          isNull(adminAuthChallengesTable.consumedAt),
        ),
      );

    const challenge = createAdminChallenge(walletAddress, origin, now.getTime());
    await db.insert(adminAuthChallengesTable).values({
      nonce: challenge.nonce,
      walletAddress,
      message: challenge.message,
      origin,
      expiresAt: challenge.expiresAt,
    });

    res.json({
      nonce: challenge.nonce,
      message: challenge.message,
      expiresAt: challenge.expiresAt.toISOString(),
    });
  },
);

router.post(
  "/admin/auth/verify",
  requireSameOrigin,
  async (req, res): Promise<void> => {
    const { walletAddress, nonce, signature } = req.body as {
      walletAddress?: unknown;
      nonce?: unknown;
      signature?: unknown;
    };
    if (
      typeof walletAddress !== "string" ||
      !isValidSolanaPublicKey(walletAddress) ||
      typeof nonce !== "string" ||
      !/^[A-Za-z0-9_-]{20,64}$/.test(nonce) ||
      !Array.isArray(signature) ||
      !signature.every(
        (byte) =>
          typeof byte === "number" &&
          Number.isInteger(byte) &&
          byte >= 0 &&
          byte <= 255,
      )
    ) {
      res.status(400).json({ error: "Invalid wallet verification request" });
      return;
    }
    if (!isAdminWalletAllowed(walletAddress)) {
      res.status(403).json({ error: "This wallet is not authorized for admin access" });
      return;
    }
    if ((process.env["SESSION_SECRET"]?.length ?? 0) < 32) {
      res.status(503).json({ error: "Admin sessions are not configured" });
      return;
    }

    const origin = getTrustedAdminOrigin(req);
    if (!origin) {
      res.status(403).json({ error: "Request origin is not allowed" });
      return;
    }

    const now = new Date();
    const [challenge] = await db
      .select()
      .from(adminAuthChallengesTable)
      .where(
        and(
          eq(adminAuthChallengesTable.nonce, nonce),
          eq(adminAuthChallengesTable.walletAddress, walletAddress),
          eq(adminAuthChallengesTable.origin, origin),
          isNull(adminAuthChallengesTable.consumedAt),
          gt(adminAuthChallengesTable.expiresAt, now),
        ),
      )
      .limit(1);

    if (
      !challenge ||
      !verifyAdminWalletSignature(walletAddress, challenge.message, signature)
    ) {
      res.status(401).json({ error: "Wallet signature is invalid or expired" });
      return;
    }

    const [consumed] = await db
      .update(adminAuthChallengesTable)
      .set({ consumedAt: now })
      .where(
        and(
          eq(adminAuthChallengesTable.nonce, nonce),
          eq(adminAuthChallengesTable.walletAddress, walletAddress),
          isNull(adminAuthChallengesTable.consumedAt),
          gt(adminAuthChallengesTable.expiresAt, now),
        ),
      )
      .returning({ nonce: adminAuthChallengesTable.nonce });
    if (!consumed) {
      res.status(401).json({ error: "Wallet challenge has already been used" });
      return;
    }

    if (!setAdminSessionCookie(res, req, walletAddress)) {
      res.status(503).json({ error: "Admin sessions are not configured" });
      return;
    }
    res.json({ authenticated: true, walletAddress });
  },
);

router.get("/admin/auth/session", (req, res): void => {
  const walletAddress = getAdminWalletFromRequest(req);
  res.json({
    authenticated: Boolean(walletAddress),
    walletAddress,
  });
});

router.post(
  "/admin/auth/logout",
  requireSameOrigin,
  (req, res): void => {
    clearAdminSessionCookie(res, req);
    res.json({ authenticated: false, walletAddress: null });
  },
);

router.get(
  "/admin/callers",
  requireAdminWallet,
  async (_req, res): Promise<void> => {
    const entries = await getFullLeaderboard({
      timeframe: "all",
      sortBy: "hitRate",
    });
    res.json({ entries });
  },
);

router.get(
  "/admin/callers/:id",
  requireAdminWallet,
  async (req, res): Promise<void> => {
    const id = Number(req.params["id"]);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: "Caller ID must be a positive integer" });
      return;
    }

    const [caller] = await db
      .select()
      .from(callersTable)
      .where(eq(callersTable.id, id))
      .limit(1);
    if (!caller) {
      res.status(404).json({ error: "Caller not found" });
      return;
    }

    const [calls, payouts, auditLog] = await Promise.all([
      db
        .select()
        .from(callsTable)
        .where(eq(callsTable.callerId, id))
        .orderBy(desc(callsTable.calledAt)),
      db
        .select()
        .from(callerPayoutsTable)
        .where(eq(callerPayoutsTable.callerId, id))
        .orderBy(desc(callerPayoutsTable.createdAt)),
      db
        .select()
        .from(certificationAuditLogTable)
        .where(eq(certificationAuditLogTable.callerId, id))
        .orderBy(desc(certificationAuditLogTable.createdAt)),
    ]);

    const mints = [...new Set(calls.map((call) => call.mint))];
    const scans = mints.length
      ? await db
          .select({
            id: tokenScansTable.id,
            mint: tokenScansTable.mint,
            symbol: tokenScansTable.symbol,
            name: tokenScansTable.name,
            priceUsd: tokenScansTable.priceUsd,
            marketCapUsd: tokenScansTable.marketCapUsd,
            fdvUsd: tokenScansTable.fdvUsd,
            liquidityUsd: tokenScansTable.liquidityUsd,
            volume24hUsd: tokenScansTable.volume24hUsd,
            priceChange24h: tokenScansTable.priceChange24h,
            top10HolderPct: tokenScansTable.top10HolderPct,
            riskScore: tokenScansTable.riskScore,
            riskLevel: tokenScansTable.riskLevel,
            riskFlags: tokenScansTable.riskFlags,
            mintAuthorityRevoked: tokenScansTable.mintAuthorityRevoked,
            freezeAuthorityRevoked: tokenScansTable.freezeAuthorityRevoked,
            lpBurnedPct: tokenScansTable.lpBurnedPct,
            isPumpFun: tokenScansTable.isPumpFun,
            pairCreatedAt: tokenScansTable.pairCreatedAt,
            scannedAt: tokenScansTable.scannedAt,
          })
          .from(tokenScansTable)
          .where(inArray(tokenScansTable.mint, mints))
          .orderBy(desc(tokenScansTable.scannedAt))
      : [];

    res.json({
      caller,
      evaluation: evaluateCallerCertification(calls),
      calls,
      scans,
      payouts,
      auditLog,
    });
  },
);

export default router;
