import { createHash } from "node:crypto";
import { Router, type IRouter } from "express";
import { and, desc, eq, gte, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  CreateAdminManualActionBody,
  CreateAdminManualActionResponse,
  GetAdminCallerPerformanceResponse,
  GetAdminCallMarketChartResponse,
  GetAdminManualActionsQueryParams,
  GetAdminManualActionsResponse,
  GetAdminOperationsStatusResponse,
  GetAdminRecommendationsResponse,
} from "@workspace/api-zod";
import {
  adminManualActionsTable,
  adminAuthChallengesTable,
  callsTable,
  callersTable,
  certificationAuditLogTable,
  treasuryPaymentNotificationsTable,
  tokenScansTable,
} from "@workspace/db/schema";
import { loadCallerPerformance } from "../services/callerPerformance";
import { getGroupCallerByProfileId } from "../services/callerGroupService";
import {
  ADMIN_CHALLENGE_TTL_MS,
  clearAdminSessionCookie,
  createAdminChallenge,
  discordTeamOrigin,
  getCookie,
  getAdminActor,
  getAdminSessionFromRequest,
  getRequestOrigin,
  getTrustedAdminOrigin,
  isValidSolanaPublicKey,
  isVaultOnlyMode,
  isVaultWallet,
  requireAdminRole,
  requireAdminWallet,
  requireSameOrigin,
  roleForWallet,
  setAdminSessionCookie,
  verifyAdminWalletSignature,
} from "../services/adminWalletAuth";
import {
  createOAuthState,
  discordAuthorizeUrl,
  exchangeDiscordCode,
  isDiscordOAuthConfigured,
  resolveDiscordIdentity,
  verifyOAuthState,
} from "../services/discordOAuth";
import { discordInstallUrl, getInstalledGuilds, leaveDiscordGuild } from "../services/discordBot";
import {
  evaluateCallerCertification,
  scoredCallFields,
  getFullLeaderboard,
} from "../services/certificationEngine";
import {
  buildBuyCallRecommendations,
  selectMonetizationCandidates,
} from "../services/recommendations";
import { getDiscordBotStatus } from "../services/discordBot";
import { getTelegramBotStatus } from "../services/telegramBot";
import {
  getOperationSignal,
  resolveOperationSignalStatus,
} from "../services/operationsHealth";
import { getPnlMarketCapCandles } from "../services/marketChart";
import { adminAuthRateLimit } from "../lib/rateLimits";

const router: IRouter = Router();

router.use("/admin", (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

router.post(
  "/admin/auth/challenge",
  adminAuthRateLimit,
  requireSameOrigin,
  async (req, res): Promise<void> => {
    const walletAddress = req.body?.walletAddress;
    if (!isValidSolanaPublicKey(walletAddress)) {
      res.status(400).json({ error: "A valid Solana wallet address is required" });
      return;
    }
    if (isVaultOnlyMode() && !isVaultWallet(walletAddress)) {
      res.status(403).json({ error: "Vault wallet required" });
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
  adminAuthRateLimit,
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
    if (isVaultOnlyMode() && !isVaultWallet(walletAddress)) {
      res.status(403).json({ error: "Vault wallet required" });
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

    if (!setAdminSessionCookie(res, req, { walletAddress })) {
      res.status(503).json({ error: "Admin sessions are not configured" });
      return;
    }
    res.json({
      authenticated: true,
      walletAddress,
      role: roleForWallet(walletAddress),
    });
  },
);

router.get("/admin/auth/session", (req, res): void => {
  const session = getAdminSessionFromRequest(req);
  res.json({
    authenticated: Boolean(session),
    walletAddress: session?.walletAddress ?? null,
    role: session?.role ?? null,
    discordUserId: session?.discordUserId ?? null,
    discordUsername: session?.discordUsername ?? null,
    guildIds: session?.guildIds ?? [],
    memberGuildIds: session?.memberGuildIds ?? [],
  });
});

router.post(
  "/admin/auth/logout",
  requireSameOrigin,
  (req, res): void => {
    clearAdminSessionCookie(res, req);
    res.json({ authenticated: false, walletAddress: null, role: null });
  },
);

const oauthCookie = "__Host-scanny_oauth";

// Bind the callback to the browser without putting the signed state in its cookie.
function oauthStateDigest(state: string): string {
  return createHash("sha256").update(state).digest("base64url");
}

router.get("/admin/auth/discord", adminAuthRateLimit, (req, res): void => {
  const teamOrigin = discordTeamOrigin();
  if (isVaultOnlyMode() && !teamOrigin) { res.status(404).end(); return; }
  const origin = getRequestOrigin(req);
  if (!origin) {
    res.status(400).type("text/plain").send("Could not determine the site origin.");
    return;
  }
  if (!isDiscordOAuthConfigured()) {
    res.status(503).type("text/plain").send("Discord sign-in is not configured.");
    return;
  }
  if (teamOrigin && (origin !== teamOrigin || req.get("host") !== new URL(teamOrigin).host)) {
    res.redirect(302, teamOrigin + "/api/admin/auth/discord");
    return;
  }
  const state = createOAuthState(origin);
  res.cookie(oauthCookie, oauthStateDigest(state), {
    httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600_000,
  });
  res.redirect(302, discordAuthorizeUrl(origin, state));
});

router.get("/admin/auth/discord/callback", adminAuthRateLimit, async (req, res): Promise<void> => {
  const teamOrigin = discordTeamOrigin();
  if (isVaultOnlyMode() && !teamOrigin) { res.status(404).end(); return; }
  const origin = getRequestOrigin(req);
  res.clearCookie(oauthCookie, { httpOnly: true, secure: true, sameSite: "lax", path: "/" });
  if (teamOrigin && (origin !== teamOrigin || req.get("host") !== new URL(teamOrigin).host)) {
    res.status(400).end();
    return;
  }
  const fail = (reason: string) => {
    const target = origin
      ? `${origin}/login?discord_error=${encodeURIComponent(reason)}`
      : "/login";
    res.redirect(302, target);
  };
  const state = typeof req.query["state"] === "string" ? req.query["state"] : "";
  const code = typeof req.query["code"] === "string" ? req.query["code"] : "";
  if (!origin || !isDiscordOAuthConfigured()) {
    fail("not_configured");
    return;
  }
  if (!state || getCookie(req, oauthCookie) !== oauthStateDigest(state) || !verifyOAuthState(state, origin)) {
    fail("bad_state");
    return;
  }
  if (!code) {
    fail(typeof req.query["error"] === "string" ? req.query["error"] : "no_code");
    return;
  }
  try {
    const accessToken = await exchangeDiscordCode(code, origin);
    const identity = await resolveDiscordIdentity(accessToken);
    if (teamOrigin && identity.role !== "team") {
      fail("team_required");
      return;
    }
    const ok = setAdminSessionCookie(res, req, {
      discordUserId: identity.user.id,
      discordUsername: identity.user.username,
      role: identity.role,
      guildIds: identity.guildIds,
      memberGuildIds: identity.memberGuildIds,
    });
    if (!ok) {
      fail("session_not_configured");
      return;
    }
    res.redirect(302, `${origin}/?discord_signed_in=${identity.role}`);
  } catch (err) {
    req.log?.warn?.(
      { err: err instanceof Error ? err.message : "unknown" },
      "Discord sign-in failed",
    );
    fail("exchange_failed");
  }
});

router.get(
  "/admin/discord/guilds",
  requireAdminWallet,
  async (req, res): Promise<void> => {
    const session = getAdminSessionFromRequest(req);
    if (!session) {
      res.status(401).json({ error: "Sign in to view the board" });
      return;
    }
    const installed = getInstalledGuilds();
    const installedIds = new Set(installed.map((guild) => guild.id));
    const isTeam = session.role === "team";
    const ownedIds = isTeam
      ? installed.map((guild) => guild.id)
      : session.guildIds;
    const joinedIds = isTeam
      ? installed.map((guild) => guild.id)
      : session.memberGuildIds;
    const shape = (guild: (typeof installed)[number], hasBot: boolean) => ({
      id: guild.id,
      name: guild.name,
      iconUrl: guild.iconUrl,
      memberCount: guild.memberCount,
      hasBot,
    });
    // Owned servers: every server the user owns (installed or not), so they
    // can install the bot on one it is missing from.
    const sessionOwned = ownedIds.map((id) => installed.find((g) => g.id === id));
    const owned = ownedIds.map((id, index) => {
      const found = sessionOwned[index];
      if (found) return shape(found, true);
      return { id, name: `Server ${id.slice(-4)}`, iconUrl: null, memberCount: null, hasBot: false };
    });
    const joined = joinedIds
      .filter((id) => !ownedIds.includes(id) && installedIds.has(id))
      .map((id) => shape(installed.find((g) => g.id === id)!, true));
    res.json({
      role: session.role,
      canManageAll: isTeam,
      /** Servers the user owns: install/uninstall is allowed here. */
      owned,
      /** Servers the user is only a member of (bot already installed). */
      joined,
    });
  },
);

router.post(
  "/admin/discord/guilds/:guildId/uninstall",
  requireSameOrigin,
  requireAdminRole("owner", "team"),
  async (req, res): Promise<void> => {
    const session = getAdminSessionFromRequest(req);
    const guildId = String(req.params["guildId"] ?? "");
    if (!session || !guildId) {
      res.status(400).json({ error: "A server id is required" });
      return;
    }
    const canManage =
      session.role === "team" || session.guildIds.includes(guildId);
    if (!canManage) {
      res.status(403).json({ error: "You do not own that server" });
      return;
    }
    try {
      await leaveDiscordGuild(guildId);
      res.json({ ok: true, guildId });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : "Could not remove the bot.",
      });
    }
  },
);

router.get(
  "/admin/discord/guilds/:guildId/invite",
  requireAdminRole("owner", "team"),
  (req, res): void => {
    const session = getAdminSessionFromRequest(req);
    const guildId = String(req.params["guildId"] ?? "");
    if (!session || !guildId) {
      res.status(400).json({ error: "A server id is required" });
      return;
    }
    const canManage =
      session.role === "team" || session.guildIds.includes(guildId);
    if (!canManage) {
      res.status(403).json({ error: "You do not own that server" });
      return;
    }
    try {
      res.json({ url: discordInstallUrl(guildId) });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : "Install link is unavailable.",
      });
    }
  },
);

router.get(
  "/admin/caller-performance",
  requireAdminRole("team"),
  async (_req, res): Promise<void> => {
    res.json(GetAdminCallerPerformanceResponse.parse(await loadCallerPerformance()));
  },
);

router.get(
  "/admin/callers",
  requireAdminRole("team"),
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
  requireAdminRole("team"),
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
  "/admin/operations",
  requireAdminRole("team"),
  async (_req, res): Promise<void> => {
    const checkedAt = new Date();
    const [databaseCheck, rpcCheck, deliverySummary] = await Promise.all([
      checkDatabaseHealth(),
      checkSolanaRpcHealth(),
      getCardDeliverySummary(),
    ]);

    const discord = getDiscordBotStatus();
    const telegram = getTelegramBotStatus();
    const discordSignal = getOperationSignal("discord");
    const telegramSignal = getOperationSignal("telegram");
    const systems = [
      {
        id: "api",
        label: "API process",
        status: "healthy",
        checkedAt,
        lastSuccessAt: checkedAt,
        lastError: null,
        nextAction: null,
        detail: `${Math.max(0, Math.floor(process.uptime()))} seconds uptime`,
      },
      databaseCheck,
      {
        id: "discord",
        label: "Discord bot",
        status: discord.connected ? "healthy" : "offline",
        checkedAt,
        lastSuccessAt: discordSignal?.lastSuccessAt ?? null,
        lastError: discord.connected
          ? null
          : "Discord bot is not connected.",
        nextAction: discord.connected
          ? null
          : process.env["DISCORD_BOT_TOKEN"]
            ? "Check the bot connection and Discord service."
            : "Configure the Discord bot and restart the API service.",
        detail: discord.connected
          ? `Connected to ${discord.guildCount} servers`
          : "No active Discord connection",
      },
      {
        id: "telegram",
        label: "Telegram bot",
        status: telegram.connected ? "healthy" : "offline",
        checkedAt,
        lastSuccessAt: telegramSignal?.lastSuccessAt ?? null,
        lastError: telegram.connected
          ? null
          : "Telegram bot is not connected.",
        nextAction: telegram.connected
          ? null
          : process.env["TELEGRAM_BOT_TOKEN"]
            ? "Check the bot connection and Telegram service."
            : "Configure the Telegram bot and restart the API service.",
        detail: telegram.connected
          ? "Bot polling is active"
          : "No active Telegram connection",
      },
      rpcCheck,
      providerSystem("geckoTerminal", "GeckoTerminal"),
      providerSystem("rugCheck", "RugCheck"),
      providerSystem("webacy", "Webacy / dd.xyz"),
      providerSystem("chartData", "Chart data"),
      providerSystem("treasuryWatcher", "Treasury watcher", 2 * 60_000),
      deliverySummary,
    ];

    res.json(
      GetAdminOperationsStatusResponse.parse({
        checkedAt,
        processUptimeSeconds: Math.max(0, Math.floor(process.uptime())),
        systems,
      }),
    );
  },
);

router.get(
  "/admin/calls/:id/market-chart",
  requireAdminRole("team"),
  async (req, res): Promise<void> => {
    const id = Number(req.params["id"]);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: "Call ID must be a positive integer" });
      return;
    }

    const [row] = await db
      .select({ call: callsTable, callerUsername: callersTable.username })
      .from(callsTable)
      .innerJoin(callersTable, eq(callsTable.callerId, callersTable.id))
      .where(eq(callsTable.id, id))
      .limit(1);
    if (!row) {
      res.status(404).json({ error: "Call not found" });
      return;
    }

    try {
      const chart = await getPnlMarketCapCandles(
        row.call.mint,
        row.call.calledAt.toISOString(),
        null,
        true,
      );
      res.json(
        GetAdminCallMarketChartResponse.parse({
          call: {
            id: row.call.id,
            mint: row.call.mint,
            symbol: row.call.symbol,
            name: row.call.name,
            callerId: row.call.callerId,
            callerUsername: row.callerUsername,
            calledAt: row.call.calledAt,
            entryMarketCapUsd: row.call.entryMarketCapUsd,
          },
          chart,
        }),
      );
    } catch (error) {
      req.log.warn(
        { callId: id, error: error instanceof Error ? error.message : "unknown" },
        "Admin market-cap chart provider failed",
      );
      res.status(502).json({ error: "Market-cap history is temporarily unavailable." });
    }
  },
);

router.get(
  "/admin/manual-actions",
  requireAdminRole("team"),
  async (req, res): Promise<void> => {
    const params = GetAdminManualActionsQueryParams.safeParse(req.query);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const rows = await db
      .select({
        entry: adminManualActionsTable,
        callerUsername: callersTable.username,
      })
      .from(adminManualActionsTable)
      .innerJoin(
        callersTable,
        eq(adminManualActionsTable.callerId, callersTable.id),
      )
      .where(
        params.data.callerId
          ? eq(adminManualActionsTable.callerId, params.data.callerId)
          : undefined,
      )
      .orderBy(desc(adminManualActionsTable.createdAt))
      .limit(200);
    res.json(
      GetAdminManualActionsResponse.parse({
        entries: rows.map(({ entry, callerUsername }) => ({
          ...entry,
          callerUsername,
        })),
      }),
    );
  },
);

router.post(
  "/admin/manual-actions",
  requireAdminRole("team"),
  async (req, res): Promise<void> => {
    const parsed = CreateAdminManualActionBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [row] = await db
      .select({ call: callsTable, callerUsername: callersTable.username })
      .from(callsTable)
      .innerJoin(callersTable, eq(callsTable.callerId, callersTable.id))
      .where(eq(callsTable.id, parsed.data.callId))
      .limit(1);
    if (!row) {
      res.status(404).json({ error: "Call not found" });
      return;
    }
    const actorWallet = getAdminActor(getAdminSessionFromRequest(req));
    if (!actorWallet) {
      res.status(401).json({ error: "Sign in required" });
      return;
    }
    const [entry] = await db
      .insert(adminManualActionsTable)
      .values({
        callId: row.call.id,
        callerId: row.call.callerId,
        action: parsed.data.action,
        mint: row.call.mint,
        symbol: row.call.symbol,
        name: row.call.name,
        amountUsd: parsed.data.amountUsd,
        note: parsed.data.note?.trim() || null,
        actorWallet,
      })
      .returning();
    res.status(201).json(
      CreateAdminManualActionResponse.parse({
        ...entry,
        callerUsername: row.callerUsername,
      }),
    );
  },
);

router.get(
  "/admin/callers/:id",
  requireAdminRole("team"),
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
        .select(scoredCallFields)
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

function providerSystem(
  id:
    | "geckoTerminal"
    | "rugCheck"
    | "solanaTracker"
    | "webacy"
    | "chartData"
    | "treasuryWatcher",
  label: string,
  staleAfterMs?: number,
) {
  const signal = getOperationSignal(id);
  const status = resolveOperationSignalStatus(
    signal,
    Date.now(),
    staleAfterMs,
  );
  const actionByStatus = {
    healthy: null,
    degraded: "Check the provider response and its configuration.",
    offline: "Check the provider connection and configuration.",
    stale: "Trigger normal app activity to refresh this health sample.",
    unknown: "No health sample is available yet; wait for normal app activity.",
  } as const;
  return {
    id,
    label,
    status,
    checkedAt: signal?.checkedAt ?? null,
    lastSuccessAt: signal?.lastSuccessAt ?? null,
    lastError: signal?.error ?? null,
    nextAction: actionByStatus[status],
    detail: signal
      ? status === "healthy"
        ? "Recent provider request succeeded"
        : "Based on recent application activity"
      : "No provider requests observed in this process",
  };
}

async function checkDatabaseHealth() {
  const checkedAt = new Date();
  try {
    await withTimeout(db.execute(sql`select 1`), 2500);
    return {
      id: "database",
      label: "Database",
      status: "healthy",
      checkedAt,
      lastSuccessAt: checkedAt,
      lastError: null,
      nextAction: null,
      detail: "Connectivity check succeeded",
    };
  } catch {
    return {
      id: "database",
      label: "Database",
      status: "degraded",
      checkedAt,
      lastSuccessAt: null,
      lastError: "Database connectivity check failed.",
      nextAction: "Check database availability and connection settings.",
      detail: "The database did not respond to the health check",
    };
  }
}

async function checkSolanaRpcHealth() {
  const checkedAt = new Date();
  try {
    const response = await fetch(
      process.env["SOLANA_RPC_URL"] || "https://api.mainnet-beta.solana.com",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getHealth",
        }),
        redirect: "error",
        signal: AbortSignal.timeout(3500),
      },
    );
    const payload = (await response.json()) as {
      result?: unknown;
      error?: unknown;
    };
    if (!response.ok || payload.result !== "ok" || payload.error) {
      throw new Error("RPC health check did not return ok.");
    }
    return {
      id: "solanaRpc",
      label: "Solana RPC",
      status: "healthy",
      checkedAt,
      lastSuccessAt: checkedAt,
      lastError: null,
      nextAction: null,
      detail: "RPC getHealth check succeeded",
    };
  } catch {
    return {
      id: "solanaRpc",
      label: "Solana RPC",
      status: "degraded",
      checkedAt,
      lastSuccessAt: null,
      lastError: "Solana RPC health check failed.",
      nextAction: "Check the configured Solana RPC endpoint.",
      detail: "The bounded RPC health check did not succeed",
    };
  }
}

async function getCardDeliverySummary() {
  const checkedAt = new Date();
  const signal = getOperationSignal("cardDelivery");
  try {
    const query = db
      .select({
        pendingFailures: sql<number>`count(*) filter (where ${treasuryPaymentNotificationsTable.status} = 'pending' and ${treasuryPaymentNotificationsTable.attempts} > 0)::int`,
        total: sql<number>`count(*)::int`,
        lastSentAt: sql<Date | null>`max(${treasuryPaymentNotificationsTable.sentAt})`,
      })
      .from(treasuryPaymentNotificationsTable);
    const [summary] = await withTimeout(Promise.resolve(query), 2500);
    const failures = Number(summary?.pendingFailures ?? 0);
    const total = Number(summary?.total ?? 0);
    const status =
      failures > 0
        ? "degraded"
        : signal
          ? resolveOperationSignalStatus(signal)
          : total > 0
            ? "healthy"
            : "unknown";
    return {
      id: "cardDelivery",
      label: "Card delivery",
      status,
      checkedAt,
      lastSuccessAt: summary?.lastSentAt ?? signal?.lastSuccessAt ?? null,
      lastError:
        failures > 0
          ? `${failures} earnings-card delivery${failures === 1 ? "" : "ies"} need attention.`
          : signal?.error ?? null,
      nextAction:
        failures > 0
          ? "Review pending earnings-card delivery retries."
          : status === "degraded"
            ? "Check the most recent earnings-card delivery."
            : status === "stale"
              ? "Review a recent earnings-card delivery to refresh this status."
              : status === "unknown"
            ? "No treasury earnings-card delivery has been recorded yet."
            : null,
      detail:
        failures > 0
          ? `${failures} pending delivery${failures === 1 ? "" : "ies"} with failed attempts`
          : status === "degraded"
            ? "A recent earnings-card delivery did not complete"
          : total > 0
            ? "No pending delivery failures"
            : "No delivery history is available",
    };
  } catch {
    return {
      id: "cardDelivery",
      label: "Card delivery",
      status: "unknown",
      checkedAt,
      lastSuccessAt: null,
      lastError: null,
      nextAction: "Card delivery history could not be checked.",
      detail: "Delivery telemetry is unavailable",
    };
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Health check timed out.")),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export default router;
