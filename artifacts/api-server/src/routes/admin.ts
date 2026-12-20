import { Router, type IRouter } from "express";
import { and, desc, eq, gte, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { GetAdminRecommendationsResponse } from "@workspace/api-zod";
import {
  adminAuthChallengesTable,
  callsTable,
  certificationAuditLogTable,
  tokenScansTable,
} from "@workspace/db/schema";
import { getGroupCallerByProfileId } from "../services/callerGroupService";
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
import {
  buildBuyCallRecommendations,
  selectMonetizationCandidates,
} from "../services/recommendations";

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
  async (req, res): Promise<void> => {
    const guildId =
      typeof req.query["guildId"] === "string" && req.query["guildId"].trim()
        ? req.query["guildId"].trim()
        : undefined;
    const entries = await getFullLeaderboard({
      timeframe: "all",
      sortBy: "hitRate",
      guildId,
    });
    res.json({ entries });
  },
);

router.get(
  "/admin/recommendations",
  requireAdminWallet,
  async (_req, res, next): Promise<void> => {
    try {
      const now = new Date();
      const recommendationWindow = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const [entries, recentCalls] = await Promise.all([
        getFullLeaderboard({ timeframe: "all", sortBy: "hitRate" }),
        db
          .select()
          .from(callsTable)
          .where(gte(callsTable.calledAt, recommendationWindow))
          .orderBy(desc(callsTable.calledAt))
          .limit(100),
      ]);

      const mints = [...new Set(recentCalls.map((call) => call.mint))];
      const scans = mints.length
        ? await db
            .select({
              mint: tokenScansTable.mint,
              scannedAt: tokenScansTable.scannedAt,
              riskLevel: tokenScansTable.riskLevel,
              riskScore: tokenScansTable.riskScore,
              liquidityUsd: tokenScansTable.liquidityUsd,
              riskFlags: tokenScansTable.riskFlags,
            })
            .from(tokenScansTable)
            .where(
              and(
                inArray(tokenScansTable.mint, mints),
                gte(tokenScansTable.scannedAt, recommendationWindow),
              ),
            )
            .orderBy(desc(tokenScansTable.scannedAt))
            .limit(500)
        : [];

      const response = {
        monetizationCandidates: selectMonetizationCandidates(entries),
        buyCallRecommendations: buildBuyCallRecommendations(
          recentCalls.map((call) => ({
            id: call.id,
            mint: call.mint,
            symbol: call.symbol,
            name: call.name,
            guildId: call.guildId,
            channelId: call.channelId,
            calledAt: call.calledAt,
            currentMarketCapUsd: call.currentMarketCapUsd,
            currentMultiplier: call.currentMultiplier,
            netReturnPct: call.netReturnPct,
            callerId: call.callerId,
          })),
          entries,
          scans,
          now,
        ),
      };

      res.json(GetAdminRecommendationsResponse.parse(response));
    } catch (error) {
      next(error);
    }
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

    const caller = await getGroupCallerByProfileId(id);
    if (!caller) {
      res.status(404).json({ error: "Caller not found" });
      return;
    }

    const scanGuildIdExpr = sql<string | null>`coalesce(${tokenScansTable.guildId}, ${tokenScansTable.rawSnapshot}->'_botContext'->>'guildId', ${tokenScansTable.rawSnapshot}->'_botAttribution'->>'guildId')`;

    const [calls, auditLog] = await Promise.all([
      db
        .select()
        .from(callsTable)
        .where(
          and(
            eq(callsTable.callerId, caller.callerId),
            eq(callsTable.guildId, caller.guildId),
          ),
        )
        .orderBy(desc(callsTable.calledAt)),
      db
        .select()
        .from(certificationAuditLogTable)
        .where(
          and(
            eq(certificationAuditLogTable.callerId, caller.callerId),
            or(
              eq(certificationAuditLogTable.guildId, caller.guildId),
              isNull(certificationAuditLogTable.guildId),
            ),
          ),
        )
        .orderBy(desc(certificationAuditLogTable.createdAt)),
    ]);

    const safeCalls = calls.map(
      ({ triggeredVaultBuy: _legacyBuyFlag, ...call }) => call,
    );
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
          .where(
            and(
              inArray(tokenScansTable.mint, mints),
              sql`${scanGuildIdExpr} = ${caller.guildId}`,
            ),
          )
          .orderBy(desc(tokenScansTable.scannedAt))
      : [];

    res.json({
      caller,
      evaluation: evaluateCallerCertification(calls),
      calls: safeCalls,
      scans,
      auditLog,
    });
  },
);

export default router;
