import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import {
  SendManualPayoutCardBody,
  SendManualPayoutCardResponse,
} from "@workspace/api-zod";
import {
  callersTable,
  callsTable,
  callerGroupProfilesTable,
  certificationAuditLogTable,
  tokenScansTable,
} from "@workspace/db/schema";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import {
  getGroupCallerByProfileId,
  getOrCreateCallerGroupProfile,
} from "../services/callerGroupService";
import {
  getDiscordBotStatus,
} from "../services/discordBot";
import { getTelegramBotStatus } from "../services/telegramBot";
import {
  getAdminActor,
  getAdminSessionFromLocals,
  requireAdminRole,
  requireSameOrigin,
} from "../services/adminWalletAuth";
import {
  approveCallerCertification,
  approveOneTimeCertificationException,
  evaluateCallerCertification,
  scoredCallFields,
  getFullLeaderboard,
  revokeCallerCertification,
  syncCallerEligibility,
} from "../services/certificationEngine";
import { notifyCallerMonetized } from "../services/certificationNotifications";
import { sendManualPayoutCard } from "../services/manualPayoutCardNotifications";
import { recordOperationSignal } from "../services/operationsHealth";

const router: IRouter = Router();

router.get("/overview", async (_req, res, next) => {
  try {
    const [leaderboard, recentCalls] = await Promise.all([
      getFullLeaderboard({ timeframe: "all" }),
      db.select().from(callsTable).orderBy(desc(callsTable.calledAt)).limit(12),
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
        recentCallouts: recentCalls.length,
      },
      topCallers: leaderboard.slice(0, 5),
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

router.get("/callers/leaderboard", async (req, res, next) => {
  try {
    const timeframe =
      req.query["timeframe"] === "7d" ||
      req.query["timeframe"] === "30d" ||
      req.query["timeframe"] === "all"
        ? (req.query["timeframe"] as "7d" | "30d" | "all")
        : "all";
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

router.get("/callers/:id", requireAdminRole("team"), async (req, res, next) => {
  try {
    const id = Number(req.params["id"]);
    const caller = await getGroupCallerByProfileId(id);
    if (!caller) {
      res.status(404).json({ error: "Caller not found" });
      return;
    }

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
    const evaluation = evaluateCallerCertification(calls);
    res.json({ caller, evaluation, calls: safeCalls, auditLog });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/callers/:id/manual-payout-card",
  requireSameOrigin,
  requireAdminRole("team"),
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
          actor: getAdminActor(getAdminSessionFromLocals(res)),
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
      recordOperationSignal(
        "cardDelivery",
        false,
        "One or more earnings-card deliveries failed.",
      );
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
  requireAdminRole("team"),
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

      const actor = getAdminActor(getAdminSessionFromLocals(res));
      if (!actor) {
        res.status(401).json({ error: "Sign in required" });
        return;
      }

      const result =
        action === "approve"
          ? await approveCallerCertification(id, actor, reason ?? undefined)
          : action === "approve_exception"
            ? await approveOneTimeCertificationException(id, actor, reason ?? undefined)
            : await revokeCallerCertification(id, actor, reason ?? undefined);
      const notification =
        action !== "revoke"
          ? await notifyCallerMonetized(result.caller, {
              evaluation: result.evaluation,
              trigger:
                action === "approve_exception"
                  ? "manual_exception"
                  : "manual_approve",
            })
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
    const [calls, callers, profiles] = await Promise.all([
      db.select().from(callsTable).orderBy(desc(callsTable.calledAt)).limit(50),
      db.select().from(callersTable),
      db.select().from(callerGroupProfilesTable),
    ]);
    const callerMap = new Map(callers.map((c) => [c.id, c]));
    const profileMap = new Map(
      profiles.map((profile) => [
        `${profile.guildId}\u0000${profile.callerId}`,
        profile,
      ]),
    );
    res.json({
      calls: calls.map((call) => {
        const caller = callerMap.get(call.callerId);
        const profile = profileMap.get(
          `${call.guildId}\u0000${call.callerId}`,
        );
        return {
          id: call.id,
          mint: call.mint,
          symbol: call.symbol,
          name: call.name,
          entryPriceUsd: call.entryPriceUsd,
          entryMarketCapUsd: call.entryMarketCapUsd,
          currentPriceUsd: call.currentPriceUsd,
          currentMarketCapUsd: call.currentMarketCapUsd,
          athMultiplier: call.athMultiplier,
          currentMultiplier: call.currentMultiplier,
          netReturnPct: call.netReturnPct,
          calledAt: call.calledAt,
          caller: caller
            ? {
                username: caller.username,
                displayName: caller.displayName,
                certificationStatus:
                  profile?.certificationStatus ?? caller.certificationStatus,
              }
            : null,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
