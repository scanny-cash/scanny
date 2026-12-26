/**
 * Team-admin controls for automated caller rewards
 * ================================================
 * Every route requires a signed-in team session; every change also requires a
 * same-origin request and is attributed to the acting admin. Nothing here can
 * read or set the payout key, and nothing here sends a transaction directly:
 * these routes only change which ledger rows the worker is allowed to send.
 */

import { Router, type IRouter, type Response } from "express";
import {
  getAdminActor,
  getAdminSessionFromRequest,
  requireAdminRole,
  requireSameOrigin,
} from "../services/adminWalletAuth";
import { getOperationSignal } from "../services/operationsHealth";
import {
  lamportsToSol,
  readRewardPayoutConfig,
  type RewardPayoutStatus,
} from "../services/rewardPayoutPolicy";
import {
  approveRewardPayout,
  cancelRewardPayout,
  getLastRewardPayoutCycle,
  getPayoutSigner,
  getRewardPayoutControls,
  getRewardPayoutTotals,
  holdRewardPayout,
  listRewardPayouts,
  retryRewardPayout,
  setRewardPayoutsPaused,
} from "../services/rewardPayoutService";

const router: IRouter = Router();

const STATUSES: RewardPayoutStatus[] = [
  "pending",
  "held",
  "sending",
  "confirmed",
  "failed",
  "cancelled",
];

router.use("/admin/reward-payouts", (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

function parseId(raw: unknown): number | null {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function rejectUnknown(res: Response): void {
  res.status(409).json({
    error: "That reward is not in a state that allows this action.",
  });
}

router.get(
  "/admin/reward-payouts",
  requireAdminRole("team"),
  async (req, res): Promise<void> => {
    const status = STATUSES.find((value) => value === req.query["status"]);
    const limit = Math.min(500, Math.max(1, Number(req.query["limit"]) || 100));
    const config = readRewardPayoutConfig();
    const signer = config.mode === "live" ? getPayoutSigner() : null;

    const [rows, totals, controls] = await Promise.all([
      listRewardPayouts({ status, limit }),
      getRewardPayoutTotals(),
      getRewardPayoutControls(),
    ]);
    const lastCycle = getLastRewardPayoutCycle();

    res.json({
      settings: {
        mode: config.mode,
        paused: controls.paused,
        pausedBy: controls.updatedBy,
        pausedAt: controls.updatedAt,
        problems: config.problems,
        startAt: config.startAt,
        sharePct: config.shareBps / 100,
        minSol: lamportsToSol(config.minLamports),
        autoMaxSol: lamportsToSol(config.autoMaxLamports),
        hardMaxSol: lamportsToSol(config.hardMaxLamports),
        dailyMaxSol: lamportsToSol(config.dailyMaxLamports),
        reserveSol: lamportsToSol(config.reserveLamports),
        payoutWallet: config.expectedPayerAddress,
        // Whether a key is loaded and matches the address above; never the key.
        signerReady:
          signer !== null && signer.address === config.expectedPayerAddress,
      },
      worker: {
        signal: getOperationSignal("rewardPayouts"),
        lastCycleAt: lastCycle?.at ?? null,
        blocker: lastCycle?.result.blocker ?? null,
      },
      totals: totals.map((row) => ({
        status: row.status,
        count: row.count,
        sol: lamportsToSol(row.lamports),
      })),
      payouts: rows.map(({ payout, callerUsername, callerDisplayName, callSymbol }) => ({
        id: payout.id,
        status: payout.status,
        holdReason: payout.holdReason,
        callerId: payout.callerId,
        callerUsername,
        callerDisplayName,
        guildId: payout.guildId,
        callId: payout.callId,
        callSymbol,
        mint: payout.mint,
        tradingWallet: payout.tradingWallet,
        positionClosedAt: payout.positionClosedAt,
        netProfitSol: lamportsToSol(payout.netProfitLamports),
        sharePct: payout.shareBps / 100,
        amountSol: lamportsToSol(payout.amountLamports),
        amountLamports: payout.amountLamports,
        payoutWallet: payout.payoutWallet,
        transactionSignature: payout.transactionSignature,
        attempts: payout.attempts,
        lastError: payout.lastError,
        decidedBy: payout.decidedBy,
        createdAt: payout.createdAt,
        sentAt: payout.sentAt,
        confirmedAt: payout.confirmedAt,
      })),
    });
  },
);

router.post(
  "/admin/reward-payouts/pause",
  requireSameOrigin,
  requireAdminRole("team"),
  async (req, res): Promise<void> => {
    const paused = (req.body as { paused?: unknown } | undefined)?.paused;
    if (typeof paused !== "boolean") {
      res.status(400).json({ error: "paused must be true or false" });
      return;
    }
    const actor = getAdminActor(getAdminSessionFromRequest(req));
    if (!actor) {
      res.status(403).json({ error: "Admin access required" });
      return;
    }
    await setRewardPayoutsPaused(paused, actor);
    res.json({ paused });
  },
);

for (const [action, handler] of [
  ["approve", approveRewardPayout],
  ["hold", holdRewardPayout],
  ["cancel", cancelRewardPayout],
] as const) {
  router.post(
    `/admin/reward-payouts/:id/${action}`,
    requireSameOrigin,
    requireAdminRole("team"),
    async (req, res): Promise<void> => {
      const id = parseId(req.params["id"]);
      const actor = getAdminActor(getAdminSessionFromRequest(req));
      if (!id) {
        res.status(400).json({ error: "Invalid reward id" });
        return;
      }
      if (!actor) {
        res.status(403).json({ error: "Admin access required" });
        return;
      }
      if (!(await handler(id, actor))) {
        rejectUnknown(res);
        return;
      }
      res.json({ id, action });
    },
  );
}

router.post(
  "/admin/reward-payouts/:id/retry",
  requireSameOrigin,
  requireAdminRole("team"),
  async (req, res): Promise<void> => {
    const id = parseId(req.params["id"]);
    const actor = getAdminActor(getAdminSessionFromRequest(req));
    if (!id) {
      res.status(400).json({ error: "Invalid reward id" });
      return;
    }
    if (!actor) {
      res.status(403).json({ error: "Admin access required" });
      return;
    }
    const confirmedNotOnChain =
      (req.body as { confirmedNotOnChain?: unknown } | undefined)
        ?.confirmedNotOnChain === true;
    const outcome = await retryRewardPayout(id, actor, confirmedNotOnChain);
    switch (outcome) {
      case "requeued":
      case "confirmed_on_chain":
        res.json({ id, outcome });
        return;
      case "still_in_flight":
        res.status(409).json({
          outcome,
          error: "The earlier transaction is still settling. Try again shortly.",
        });
        return;
      case "needs_confirmation":
        res.status(409).json({
          outcome,
          error:
            "The chain has no record of the earlier transaction. Check its signature on an explorer, then retry with confirmedNotOnChain set to true.",
        });
        return;
      default:
        rejectUnknown(res);
    }
  },
);

export default router;
