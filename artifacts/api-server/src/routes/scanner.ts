import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import {
  callersTable,
  callsTable,
  callerPayoutsTable,
  certificationAuditLogTable,
  tokenScansTable,
  vaultPositionsTable,
  vaultsTable,
} from "@workspace/db/schema";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { getGroupCallerByProfileId } from "../services/callerGroupService";
import {
  executeDiscordCommand,
  getDiscordBotStatus,
  recordLiveScanAndCall,
} from "../services/discordBot";
import { getTelegramBotStatus } from "../services/telegramBot";
import {
  getAdminWalletFromLocals,
  requireAdminWallet,
  requireSameOrigin,
} from "../services/adminWalletAuth";
import {
  approveCallerCertification,
  evaluateCallerCertification,
  getFullLeaderboard,
  revokeCallerCertification,
} from "../services/certificationEngine";
import { notifyCallerMonetized } from "../services/certificationNotifications";
import {
  closeVaultPosition,
  ensureSeededTreasuryAndDemoData,
  getTreasuryOverview,
  lamportsToSol,
  recordFeeSplit,
} from "../services/treasuryVaultEngine";

const router: IRouter = Router();

// Ensure demo data & the single Solana vault exist on first request
router.use(async (_req, _res, next) => {
  try {
    await ensureSeededTreasuryAndDemoData();
    next();
  } catch (err) {
    next(err);
  }
});

router.get("/overview", async (_req, res, next) => {
  try {
    const [treasury, leaderboard, recentScans, recentCalls, openPositions] =
      await Promise.all([
        getTreasuryOverview(),
        getFullLeaderboard({ timeframe: "30d" }),
        db
          .select()
          .from(tokenScansTable)
          .orderBy(desc(tokenScansTable.scannedAt))
          .limit(10),
        db
          .select()
          .from(callsTable)
          .orderBy(desc(callsTable.calledAt))
          .limit(12),
        db
          .select()
          .from(vaultPositionsTable)
          .where(eq(vaultPositionsTable.status, "open"))
          .orderBy(desc(vaultPositionsTable.openedAt)),
      ]);

    const certifiedCount = leaderboard.filter(
      (e) => e.caller.certificationStatus === "certified",
    ).length;
    const eligibleCount = leaderboard.filter(
      (e) => e.caller.certificationStatus === "eligible",
    ).length;

    res.json({
      botStatus: {
        discord: getDiscordBotStatus(),
        telegram: getTelegramBotStatus(),
      },
      counts: {
        totalCallers: leaderboard.length,
        certifiedCallers: certifiedCount,
        eligibleCallers: eligibleCount,
        recentScans: recentScans.length,
        openPositions: openPositions.length,
      },
      treasury,
      topCallers: leaderboard.slice(0, 5),
      recentScans,
      recentCalls,
    });
  } catch (err) {
    next(err);
  }
});

router.get("/scanner/scans", async (_req, res, next) => {
  try {
    const scans = await db
      .select()
      .from(tokenScansTable)
      .orderBy(desc(tokenScansTable.scannedAt))
      .limit(30);
    res.json({ scans });
  } catch (err) {
    next(err);
  }
});

router.post("/scanner/scan", async (req, res, next) => {
  try {
    const { mint, logAsCall = false, callerId } = req.body as {
      mint?: string;
      logAsCall?: boolean;
      callerId?: number;
    };

    if (!mint || typeof mint !== "string") {
      res.status(400).json({ error: "mint is required" });
      return;
    }

    let ctx: {
      discordUserId: string;
      username: string;
      displayName: string;
      channelId: string;
      guildId?: string;
    } = {
      discordUserId: "100100100100100101",
      username: "sol_sniper",
      displayName: "SolSniper",
      channelId: "#alpha-calls",
    };

    if (callerId) {
      const foundGroup = await getGroupCallerByProfileId(Number(callerId));
      if (foundGroup) {
        ctx = {
          discordUserId: foundGroup.discordUserId,
          username: foundGroup.username,
          displayName: foundGroup.displayName,
          channelId: "#alpha-calls",
          guildId: foundGroup.guildId,
        };
      } else {
        const [found] = await db
          .select()
          .from(callersTable)
          .where(eq(callersTable.id, Number(callerId)));
        if (found) {
          ctx = {
            discordUserId: found.discordUserId,
            username: found.username,
            displayName: found.displayName,
            channelId: "#alpha-calls",
            guildId: found.guildId,
          };
        }
      }
    }

    const result = await recordLiveScanAndCall({
      mint,
      ctx,
      logAsCall: Boolean(logAsCall),
    });

    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Scan failed";
    res.status(400).json({ error: message });
  }
});

router.post("/discord/simulate", async (req, res, next) => {
  try {
    const { input, callerId } = req.body as {
      input?: string;
      callerId?: number;
    };
    if (!input || typeof input !== "string") {
      res.status(400).json({ error: "input command is required" });
      return;
    }

    let ctx: {
      discordUserId: string;
      username: string;
      displayName: string;
      channelId: string;
      guildId?: string;
    } = {
      discordUserId: "100100100100100101",
      username: "sol_sniper",
      displayName: "SolSniper",
      channelId: "#alpha-calls",
    };

    if (callerId) {
      const foundGroup = await getGroupCallerByProfileId(Number(callerId));
      if (foundGroup) {
        ctx = {
          discordUserId: foundGroup.discordUserId,
          username: foundGroup.username,
          displayName: foundGroup.displayName,
          channelId: "#alpha-calls",
          guildId: foundGroup.guildId,
        };
      } else {
        const [found] = await db
          .select()
          .from(callersTable)
          .where(eq(callersTable.id, Number(callerId)));
        if (found) {
          ctx = {
            discordUserId: found.discordUserId,
            username: found.username,
            displayName: found.displayName,
            channelId: "#alpha-calls",
            guildId: found.guildId,
          };
        }
      }
    }

    const result = await executeDiscordCommand(input, ctx);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Command failed";
    res.status(400).json({ error: message });
  }
});

router.get("/callers/leaderboard", async (req, res, next) => {
  try {
    const timeframe =
      req.query["timeframe"] === "7d" ||
      req.query["timeframe"] === "30d" ||
      req.query["timeframe"] === "all"
        ? (req.query["timeframe"] as "7d" | "30d" | "all")
        : "30d";
    const sortBy =
      req.query["sortBy"] === "aggregateReturn" ||
      req.query["sortBy"] === "avgAth" ||
      req.query["sortBy"] === "calls"
        ? (req.query["sortBy"] as "aggregateReturn" | "avgAth" | "calls")
        : "hitRate";
    const certifiedOnly = req.query["certifiedOnly"] === "true";
    const guildId =
      typeof req.query["guildId"] === "string" && req.query["guildId"].trim()
        ? req.query["guildId"].trim()
        : undefined;

    const entries = await getFullLeaderboard({
      timeframe,
      sortBy,
      certifiedOnly,
      guildId,
    });
    res.json({ timeframe, sortBy, entries });
  } catch (err) {
    next(err);
  }
});

router.get("/callers/:id", requireAdminWallet, async (req, res, next) => {
  try {
    const id = Number(req.params["id"]);
    const caller = await getGroupCallerByProfileId(id);
    if (!caller) {
      res.status(404).json({ error: "Caller not found" });
      return;
    }

    const effectivePayoutGuildId = sql<string | null>`coalesce(${callerPayoutsTable.guildId}, ${callsTable.guildId})`;
    const [calls, payoutRows, auditLog] = await Promise.all([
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
        .select({ payout: callerPayoutsTable })
        .from(callerPayoutsTable)
        .leftJoin(
          vaultPositionsTable,
          eq(callerPayoutsTable.positionId, vaultPositionsTable.id),
        )
        .leftJoin(callsTable, eq(vaultPositionsTable.callId, callsTable.id))
        .where(
          and(
            eq(callerPayoutsTable.callerId, caller.callerId),
            sql`${effectivePayoutGuildId} = ${caller.guildId}`,
          ),
        )
        .orderBy(desc(callerPayoutsTable.createdAt)),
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
    const payouts = payoutRows.map((row) => row.payout);

    const evaluation = evaluateCallerCertification(calls);
    res.json({ caller, evaluation, calls, payouts, auditLog });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/callers/:id/certify",
  requireSameOrigin,
  requireAdminWallet,
  async (req, res) => {
    try {
      const id = Number(req.params["id"]);
      if (!Number.isSafeInteger(id) || id <= 0) {
        res.status(400).json({ error: "Caller ID must be a positive integer" });
        return;
      }

      const { action, reason } = req.body as {
        action?: "approve" | "revoke";
        reason?: string | null;
      };
      if (action !== "approve" && action !== "revoke") {
        res.status(400).json({ error: "action must be 'approve' or 'revoke'" });
        return;
      }
      if (reason !== undefined && reason !== null && typeof reason !== "string") {
        res.status(400).json({ error: "reason must be a string" });
        return;
      }
      if (typeof reason === "string" && reason.length > 500) {
        res.status(400).json({ error: "reason must be 500 characters or fewer" });
        return;
      }

      const actor = getAdminWalletFromLocals(res);
      if (!actor) {
        res.status(401).json({ error: "Admin wallet authentication required" });
        return;
      }

      const result =
        action === "approve"
          ? await approveCallerCertification(id, actor, reason ?? undefined)
          : await revokeCallerCertification(id, actor, reason ?? undefined);
      const notification =
        action === "approve"
          ? await notifyCallerMonetized(result.caller)
          : null;

      res.json({ ...result, notification });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Certification update failed";
      res.status(400).json({ error: message });
    }
  },
);

router.get("/calls", async (_req, res, next) => {
  try {
    const [calls, callers] = await Promise.all([
      db.select().from(callsTable).orderBy(desc(callsTable.calledAt)).limit(50),
      db.select().from(callersTable),
    ]);
    const callerMap = new Map(callers.map((c) => [c.id, c]));
    res.json({
      calls: calls.map((c) => ({
        ...c,
        caller: callerMap.get(c.callerId) ?? null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/vaults", async (_req, res, next) => {
  try {
    const [treasury, positions, callers] = await Promise.all([
      getTreasuryOverview(),
      db
        .select()
        .from(vaultPositionsTable)
        .orderBy(desc(vaultPositionsTable.openedAt))
        .limit(60),
      db.select().from(callersTable),
    ]);

    const callerMap = new Map(callers.map((c) => [c.id, c]));
    const vaultMap = new Map(treasury.vaults.map((v) => [v.id, v]));

    res.json({
      vaults: treasury.vaults.map((v) => ({
        ...v,
        balanceSol: lamportsToSol(v.balanceLamports),
        allocatedSol: lamportsToSol(v.allocatedLamports),
        totalDepositedSol: lamportsToSol(v.totalDepositedLamports),
        realizedPnlSol: lamportsToSol(v.realizedPnlLamports),
        totalCallerPayoutsSol: lamportsToSol(v.totalCallerPayoutsLamports),
      })),
      totals: treasury.totals,
      positions: positions.map((p) => ({
        ...p,
        vaultName: vaultMap.get(p.vaultId)?.name ?? `Vault #${p.vaultId}`,
        callerUsername: callerMap.get(p.callerId)?.username ?? "unknown",
        costBasisSol: lamportsToSol(p.costBasisLamports),
        entryFeeSol: lamportsToSol(p.entryFeeLamports),
        exitFeeSol: lamportsToSol(p.exitFeeLamports),
        grossProceedsSol:
          p.grossProceedsLamports !== null
            ? lamportsToSol(p.grossProceedsLamports)
            : null,
        realizedNetProfitSol:
          p.realizedNetProfitLamports !== null
            ? lamportsToSol(p.realizedNetProfitLamports)
            : null,
        callerPayoutSol: lamportsToSol(p.callerPayoutLamports),
        vaultRetainedSol: lamportsToSol(p.vaultRetainedLamports),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/vaults/positions/:id/close", async (req, res) => {
  try {
    const id = Number(req.params["id"]);
    const { exitPriceUsd, exitMultiplier } = req.body as {
      exitPriceUsd?: number;
      exitMultiplier?: number;
    };

    const [existing] = await db
      .select()
      .from(vaultPositionsTable)
      .where(eq(vaultPositionsTable.id, id));
    if (!existing) {
      res.status(404).json({ error: "Position not found" });
      return;
    }

    const computedExitPrice =
      exitPriceUsd !== undefined
        ? Number(exitPriceUsd)
        : exitMultiplier !== undefined
          ? Number((existing.entryPriceUsd * Number(exitMultiplier)).toFixed(8))
          : existing.currentPriceUsd;

    const result = await closeVaultPosition(id, computedExitPrice);
    res.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to close position";
    res.status(400).json({ error: message });
  }
});

router.get("/treasury", async (_req, res, next) => {
  try {
    const [overview, callers, vaults] = await Promise.all([
      getTreasuryOverview(),
      db.select().from(callersTable),
      db.select().from(vaultsTable),
    ]);
    const callerMap = new Map(callers.map((c) => [c.id, c]));
    const vaultMap = new Map(vaults.map((v) => [v.id, v]));

    res.json({
      ...overview,
      payouts: overview.payouts.map((p) => ({
        ...p,
        callerUsername: callerMap.get(p.callerId)?.username ?? "unknown",
        vaultName: vaultMap.get(p.vaultId)?.name ?? `Vault #${p.vaultId}`,
        realizedNetProfitSol: lamportsToSol(p.realizedNetProfitLamports),
        payoutSol: lamportsToSol(p.payoutLamports),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/treasury/fee-split", async (req, res) => {
  try {
    const { sourceLabel, amountSol, sourceTxSignature } = req.body as {
      sourceLabel?: string;
      amountSol?: number;
      sourceTxSignature?: string;
    };

    if (!amountSol || Number(amountSol) <= 0) {
      res.status(400).json({ error: "amountSol must be greater than 0" });
      return;
    }

    const result = await recordFeeSplit({
      sourceLabel:
        sourceLabel?.trim() || "Pump.fun Creator Fee Deposit (Simulated)",
      amountSol: Number(amountSol),
      sourceTxSignature,
    });
    res.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to record fee split";
    res.status(400).json({ error: message });
  }
});

export default router;
