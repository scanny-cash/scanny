import { Router, type IRouter } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "@workspace/db";
import {
  DismissScannerEventBody,
  DismissScannerEventResponse,
  SendManualPayoutCardBody,
  SendManualPayoutCardResponse,
} from "@workspace/api-zod";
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
import {
  getGroupCallerByProfileId,
  getOrCreateCallerGroupProfile,
} from "../services/callerGroupService";
import {
  canDismissScan,
  deleteDismissedScanHistoryEntry,
  executeDiscordCommand,
  getDiscordBotStatus,
  recordLiveScanAndCall,
  SCAN_DISMISS_WINDOW_MS,
} from "../services/discordBot";
import { getTelegramBotStatus } from "../services/telegramBot";
import {
  getAdminWalletFromLocals,
  requireAdminWallet,
  requireSameOrigin,
} from "../services/adminWalletAuth";
import {
  approveCallerCertification,
  approveOneTimeCertificationException,
  evaluateCallerCertification,
  getFullLeaderboard,
  revokeCallerCertification,
  syncCallerEligibility,
} from "../services/certificationEngine";
import { notifyCallerMonetized } from "../services/certificationNotifications";
import { sendManualPayoutCard } from "../services/manualPayoutCardNotifications";
import {
  closeVaultPosition,
  ensureSeededTreasuryAndDemoData,
  getTreasuryOverview,
  lamportsToSol,
  recordFeeSplit,
} from "../services/treasuryVaultEngine";

const router: IRouter = Router();

type ScanDismissTokenClaims = {
  scanId: number;
  callId: number;
  mint: string;
  ownerId: string;
  channelId: string;
  guildId: string;
  scannedAt: Date;
};

function createScanDismissToken(claims: ScanDismissTokenClaims): string {
  const secret = process.env["SESSION_SECRET"];
  if (!secret) {
    throw new Error("SESSION_SECRET is required to issue scan dismissal tokens.");
  }
  const payload = JSON.stringify([
    claims.scanId,
    claims.callId,
    claims.mint,
    claims.ownerId,
    claims.channelId,
    claims.guildId,
    claims.scannedAt.getTime(),
  ]);
  return createHmac("sha256", secret).update(payload).digest("hex");
}

function isValidScanDismissToken(
  token: string,
  claims: ScanDismissTokenClaims,
): boolean {
  if (!/^[a-f0-9]{64}$/i.test(token)) return false;
  const expected = Buffer.from(createScanDismissToken(claims), "hex");
  const received = Buffer.from(token, "hex");
  return timingSafeEqual(expected, received);
}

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
    const { mint, callerId } = req.body as {
      mint?: string;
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
    });

    const [scanRecord] = await db
      .select({
        id: tokenScansTable.id,
        mint: tokenScansTable.mint,
        scannedByDiscordId: tokenScansTable.scannedByDiscordId,
        channelId: tokenScansTable.channelId,
        guildId: tokenScansTable.guildId,
        scannedAt: tokenScansTable.scannedAt,
      })
      .from(tokenScansTable)
      .where(eq(tokenScansTable.id, result.scanHistoryId))
      .limit(1);
    res.json({
      ...result,
      callId: result.call.id,
      dismissibleUntil: scanRecord
        ? scanRecord.scannedAt.getTime() + SCAN_DISMISS_WINDOW_MS
        : null,
      dismissToken:
        scanRecord?.scannedByDiscordId &&
        scanRecord.channelId &&
        scanRecord.guildId
          ? createScanDismissToken({
              scanId: scanRecord.id,
              callId: result.call.id,
              mint: scanRecord.mint,
              ownerId: scanRecord.scannedByDiscordId,
              channelId: scanRecord.channelId,
              guildId: scanRecord.guildId,
              scannedAt: scanRecord.scannedAt,
            })
          : null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Scan failed";
    res.status(400).json({ error: message });
  }
});

router.post("/scanner/scans/:scanId/dismiss", async (req, res, next) => {
  try {
    const scanId = Number(req.params["scanId"]);
    const body = DismissScannerEventBody.safeParse(req.body);
    if (
      !Number.isInteger(scanId) ||
      scanId <= 0 ||
      !body.success
    ) {
      res.status(400).json({ error: "A valid scan dismissal request is required" });
      return;
    }
    const { callId, dismissToken } = body.data;

    const [scan] = await db
      .select({
        id: tokenScansTable.id,
        mint: tokenScansTable.mint,
        scannedByDiscordId: tokenScansTable.scannedByDiscordId,
        channelId: tokenScansTable.channelId,
        guildId: tokenScansTable.guildId,
        scannedAt: tokenScansTable.scannedAt,
      })
      .from(tokenScansTable)
      .where(eq(tokenScansTable.id, scanId))
      .limit(1);
    if (
      !scan ||
      !scan.guildId ||
      !scan.channelId ||
      !scan.scannedByDiscordId
    ) {
      res.status(404).json({ error: "Scan not found" });
      return;
    }
    if (
      !isValidScanDismissToken(dismissToken, {
        scanId,
        callId,
        mint: scan.mint,
        ownerId: scan.scannedByDiscordId,
        channelId: scan.channelId,
        guildId: scan.guildId,
        scannedAt: scan.scannedAt,
      })
    ) {
      res.status(403).json({ error: "This dismissal request is not valid" });
      return;
    }
    if (!canDismissScan(scan.scannedAt.getTime())) {
      res.status(410).json({ error: "This scan can no longer be dismissed" });
      return;
    }

    const dismissed = await deleteDismissedScanHistoryEntry({
      scanId,
      mint: scan.mint,
      discordUserId: scan.scannedByDiscordId,
      channelId: scan.channelId,
      callId,
    });
    if (!dismissed) {
      res.status(409).json({ error: "This scan or call has already changed" });
      return;
    }

    const [callerIdentity] = await db
      .select()
      .from(callersTable)
      .where(eq(callersTable.discordUserId, scan.scannedByDiscordId))
      .limit(1);
    if (callerIdentity) {
      const groupCaller = await getOrCreateCallerGroupProfile(
        callerIdentity,
        scan.guildId,
      );
      await syncCallerEligibility(groupCaller.id);
    }
    res.json(DismissScannerEventResponse.parse({ dismissed: true }));
  } catch (err) {
    next(err);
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
    const scanId =
      typeof result.data?.scanId === "number" ? result.data.scanId : null;
    const callId =
      typeof result.data?.callId === "number" ? result.data.callId : null;
    const [scanRecord] = scanId
      ? await db
          .select({
            id: tokenScansTable.id,
            mint: tokenScansTable.mint,
            scannedByDiscordId: tokenScansTable.scannedByDiscordId,
            channelId: tokenScansTable.channelId,
            guildId: tokenScansTable.guildId,
            scannedAt: tokenScansTable.scannedAt,
          })
          .from(tokenScansTable)
          .where(eq(tokenScansTable.id, scanId))
          .limit(1)
      : [];
    res.json({
      ...result,
      dismissibleUntil: scanRecord
        ? scanRecord.scannedAt.getTime() + SCAN_DISMISS_WINDOW_MS
        : null,
      dismissToken:
        scanRecord &&
        callId !== null &&
        scanRecord.scannedByDiscordId &&
        scanRecord.channelId &&
        scanRecord.guildId
          ? createScanDismissToken({
              scanId: scanRecord.id,
              callId,
              mint: scanRecord.mint,
              ownerId: scanRecord.scannedByDiscordId,
              channelId: scanRecord.channelId,
              guildId: scanRecord.guildId,
              scannedAt: scanRecord.scannedAt,
            })
          : null,
    });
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
  "/callers/:id/manual-payout-card",
  requireSameOrigin,
  requireAdminWallet,
  async (req, res): Promise<void> => {
    const id = Number(req.params["id"]);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: "Caller ID must be a positive integer" });
      return;
    }

    const body = SendManualPayoutCardBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "A valid manual payment card request is required" });
      return;
    }
    if (!body.data.sendPrivate && !body.data.sendServer) {
      res.status(400).json({ error: "Select at least one delivery destination" });
      return;
    }

    const caller = await getGroupCallerByProfileId(id);
    if (!caller) {
      res.status(404).json({ error: "Caller not found" });
      return;
    }

    try {
      const result = await sendManualPayoutCard({
        caller,
        amountUsd: body.data.amountUsd,
        sendPrivate: body.data.sendPrivate,
        sendServer: body.data.sendServer,
      });
      req.log.info(
        {
          actor: getAdminWalletFromLocals(res),
          callerId: caller.callerId,
          guildId: caller.guildId,
          amountUsd: body.data.amountUsd,
          privateSent: result.privateSent,
          serverSent: result.serverSent,
          status: result.status,
        },
        "Manual payment card delivery completed",
      );
      res.json(SendManualPayoutCardResponse.parse(result));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Payment card could not be prepared";
      req.log.error({ callerId: caller.callerId, err: error }, "Manual payment card failed");
      res.status(502).json({ error: message });
    }
  },
);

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
        action?: "approve" | "approve_exception" | "revoke";
        reason?: string | null;
      };
      if (
        action !== "approve" &&
        action !== "approve_exception" &&
        action !== "revoke"
      ) {
        res.status(400).json({
          error: "action must be 'approve', 'approve_exception', or 'revoke'",
        });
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
          : action === "approve_exception"
            ? await approveOneTimeCertificationException(id, actor)
            : await revokeCallerCertification(id, actor, reason ?? undefined);
      const notification =
        action !== "revoke"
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
