/**
 * Private Team-Admin Trading Wallet Monitoring & RL/ML Dataset Export Routes
 * ==========================================================================
 * Strictly gated behind `requireAdminRole("team")` + `Cache-Control: private, no-store`
 * (and blocked on scannycards.fun by cardDomainGuard). Never exposes private keys
 * (only read-only public addresses) and never surfaces in public bot/site copy.
 */

import { Router, type IRouter, type RequestHandler } from "express";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callOutcomeSnapshotsTable,
  callsTable,
  callersTable,
  smartMoneySwapsTable,
  tradingWalletTradesTable,
  tradingWalletWatcherStateTable,
  tradingPositionQuotesTable,
} from "@workspace/db/schema";
import {
  requireAdminRole,
  requireSameOrigin,
  hasTradingDatasetBearer,
  hasRewardRecipientBearer,
  isValidSolanaPublicKey,
} from "../services/adminWalletAuth";
import { getConfiguredSmartMoneyWallets } from "../services/smartMoneyWatcher";
import { rewardRecipient } from "../services/treasuryPaymentWatcher";
import { getOperationSignal } from "../services/operationsHealth";
import {
  getAllWalletPositions,
  getConfiguredTradingWallets,
  pollTradingWalletsOnce,
} from "../services/tradingWalletWatcher";
import { pollCallOutcomesOnce } from "../services/callOutcomeTracker";
import {
  loadRlDecisionDataset,
  serializeDatasetToCsv,
  serializeDatasetToJsonl,
} from "../services/rlDatasetService";

const router: IRouter = Router();

/** Headless dataset pulls use a separate env-only bearer token; browser admins retain wallet sessions. */
const requireDatasetAccess: RequestHandler = (req, res, next) => {
  if (hasTradingDatasetBearer(req)) { next(); return; }
  requireAdminRole("team")(req, res, next);
};

router.use("/admin/trading", (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

router.get("/admin/trading/reward-recipient", async (req, res): Promise<void> => {
  if (!hasRewardRecipientBearer(req)) { res.sendStatus(401); return; }
  const raw = req.query["callerId"];
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,9}$/.test(raw) || Number(raw) > 2147483647) {
    res.sendStatus(400);
    return;
  }
  res.json(await rewardRecipient(Number(raw)));
});

router.get(
  "/admin/trading/status",
  requireAdminRole("team"),
  async (_req, res): Promise<void> => {
    const wallets = getConfiguredTradingWallets();
    const [watcherStates, tradeStats, horizonCounts, positions] =
      await Promise.all([
        db.select().from(tradingWalletWatcherStateTable),
        db
          .select({
            totalTrades: sql<number>`count(*)::int`,
            buys: sql<number>`count(*) filter (where ${tradingWalletTradesTable.side} = 'buy')::int`,
            sells: sql<number>`count(*) filter (where ${tradingWalletTradesTable.side} = 'sell')::int`,
            matchedTrades: sql<number>`count(*) filter (where ${tradingWalletTradesTable.matchedCallId} is not null)::int`,
          })
          .from(tradingWalletTradesTable),
        db
          .select({
            horizon: callOutcomeSnapshotsTable.horizon,
            count: sql<number>`count(*)::int`,
          })
          .from(callOutcomeSnapshotsTable)
          .where(sql`price_usd > 0 and liquidity_usd > 0 and return_multiple is not null`)
          .groupBy(callOutcomeSnapshotsTable.horizon),
        getAllWalletPositions(),
      ]);

    const openPositions = positions.filter((p) => p.status === "open");
    const closedPositions = positions.filter((p) => p.status === "closed");
    const realizedPnlUsd = positions.reduce(
      (sum, p) => sum + (p.realizedPnlUsd ?? 0),
      0,
    );
    const realizedPnlSol = positions.reduce(
      (sum, p) => sum + (p.realizedPnlSol ?? 0),
      0,
    );
    const matchedPositions = positions.filter((p) => p.matchedCallId !== null);

    res.json({
      configuredWallets: wallets,
      watcherSignal: getOperationSignal("tradingWalletWatcher"),
      outcomeTrackerSignal: getOperationSignal("callOutcomeTracker"),
      watcherStates,
      trades: tradeStats[0] ?? {
        totalTrades: 0,
        buys: 0,
        sells: 0,
        matchedTrades: 0,
      },
      positions: {
        total: positions.length,
        open: openPositions.length,
        closed: closedPositions.length,
        matchedToCalls: matchedPositions.length,
        uncalled: positions.length - matchedPositions.length,
        realizedPnlUsd,
        realizedPnlSol,
      },
      outcomeSnapshotsByHorizon: Object.fromEntries(
        horizonCounts.map((row) => [row.horizon, row.count]),
      ),
    });
  },
);

router.get(
  "/admin/trading/trades",
  requireAdminRole("team"),
  async (req, res): Promise<void> => {
    const wallet =
      typeof req.query["wallet"] === "string"
        ? req.query["wallet"].trim()
        : undefined;
    const mint =
      typeof req.query["mint"] === "string"
        ? req.query["mint"].trim()
        : undefined;
    const side =
      req.query["side"] === "buy" || req.query["side"] === "sell"
        ? req.query["side"]
        : undefined;
    const limit = Math.min(
      500,
      Math.max(1, Number(req.query["limit"]) || 100),
    );

    const conditions = [];
    if (wallet) {
      conditions.push(eq(tradingWalletTradesTable.walletAddress, wallet));
    }
    if (mint) {
      conditions.push(eq(tradingWalletTradesTable.mint, mint));
    }
    if (side) {
      conditions.push(eq(tradingWalletTradesTable.side, side));
    }

    const rows = await db
      .select({
        trade: tradingWalletTradesTable,
        callSymbol: callsTable.symbol,
        callEntryMarketCapUsd: callsTable.entryMarketCapUsd,
        callAthMultiplier: callsTable.athMultiplier,
        callerUsername: callersTable.username,
      })
      .from(tradingWalletTradesTable)
      .leftJoin(
        callsTable,
        eq(tradingWalletTradesTable.matchedCallId, callsTable.id),
      )
      .leftJoin(callersTable, eq(callsTable.callerId, callersTable.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(tradingWalletTradesTable.blockTime))
      .limit(limit);

    res.json({
      trades: rows.map((r) => ({
        ...r.trade,
        callSymbol: r.callSymbol,
        callEntryMarketCapUsd: r.callEntryMarketCapUsd,
        callAthMultiplier: r.callAthMultiplier,
        callerUsername: r.callerUsername,
      })),
    });
  },
);

router.get(
  "/admin/trading/positions",
  requireAdminRole("team"),
  async (req, res): Promise<void> => {
    const wallet =
      typeof req.query["wallet"] === "string" && req.query["wallet"].trim()
        ? req.query["wallet"].trim()
        : undefined;
    const status =
      req.query["status"] === "open" || req.query["status"] === "closed"
        ? req.query["status"]
        : undefined;
    const limit = Math.min(
      500,
      Math.max(1, Number(req.query["limit"]) || 100),
    );

    const all = await getAllWalletPositions(wallet);
    const filtered = status ? all.filter((p) => p.status === status) : all;
    res.json({
      positions: filtered.slice(0, limit),
      total: filtered.length,
    });
  },
);

// Signed signals carry calls.caller_id, the foreign key to callers.id. Resolve
// just those names and price-chart markers without exporting wallet identities.
router.get(
  "/admin/trading/desk-context",
  requireDatasetAccess,
  async (req, res): Promise<void> => {
    const rawIds = req.query["callerIds"];
    const mint = req.query["mint"];
    if (rawIds === undefined && mint === undefined) {
      res.status(400).json({ error: "Supply callerIds or mint" });
      return;
    }
    if (mint !== undefined && (typeof mint !== "string" || !isValidSolanaPublicKey(mint))) {
      res.status(400).json({ error: "Invalid mint" });
      return;
    }
    const ids = typeof rawIds === "string" ? rawIds.split(",") : [];
    if (rawIds !== undefined && (!ids.length || ids.length > 100 ||
        ids.some(id => !/^[1-9][0-9]{0,9}$/.test(id) || Number(id) > 2_147_483_647))) {
      res.status(400).json({ error: "Expected up to 100 positive caller IDs" });
      return;
    }

    const callerIds = [...new Set(ids.map(Number))];
    const wallets = getConfiguredSmartMoneyWallets();
    try {
      const [names, swaps] = await Promise.all([
        callerIds.length ? db.select({
          callerId: callersTable.id,
          username: callersTable.username,
          // Telegram display names may be private first/last names.
          discordName: sql<string | null>`case when ${callersTable.discordUserId} ~ '^[0-9]+$'
            then ${callersTable.displayName} end`,
        }).from(callersTable).where(inArray(callersTable.id, callerIds)).limit(100) : [],
        mint && wallets.length ? db.select({
          blockTime: smartMoneySwapsTable.blockTime,
          side: smartMoneySwapsTable.side,
        }).from(smartMoneySwapsTable).where(and(
          eq(smartMoneySwapsTable.mint, mint),
          inArray(smartMoneySwapsTable.walletAddress, wallets),
          inArray(smartMoneySwapsTable.side, ["buy", "sell"]),
          lte(smartMoneySwapsTable.blockTime, new Date()),
        )).orderBy(desc(smartMoneySwapsTable.blockTime), desc(smartMoneySwapsTable.id)).limit(500) : [],
      ]);
      const callers = names.flatMap(({ callerId, username, discordName }) => {
        const name = username.trim() || discordName?.trim();
        if (!name || /^telegram_(?:[0-9]+|unknown)$/.test(name)) return [];
        return [{ callerId, name: name.slice(0, 80) }];
      });
      const walletEvents = swaps.reverse().map(({ blockTime, side }) => ({
        at: Math.floor(blockTime.getTime() / 1000), side,
      }));
      res.json({ callers, walletEvents, walletTracking: wallets.length > 0 });
    } catch {
      res.status(503).json({ error: "Desk context unavailable" });
    }
  },
);

router.get(
  "/admin/trading/dataset",
  requireDatasetAccess,
  async (req, res): Promise<void> => {
    const format =
      req.query["format"] === "csv" || req.query["format"] === "json"
        ? req.query["format"]
        : "jsonl";
    const includeUncalled =
      req.query["includeUncalled"] === "true" ||
      req.query["includeUncalled"] === "1";
    const guildId =
      typeof req.query["guildId"] === "string" && req.query["guildId"].trim()
        ? req.query["guildId"].trim()
        : undefined;
    const limit = Math.min(
      10_000,
      Math.max(1, Number(req.query["limit"]) || 5000),
    );

    const parseDate = (value: unknown): Date | undefined => {
      if (typeof value !== "string" || !value.trim()) return undefined;
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? undefined : d;
    };

    const rows = await loadRlDecisionDataset({
      since: parseDate(req.query["since"]),
      until: parseDate(req.query["until"]),
      guildId,
      includeUncalled,
      limit,
    });

    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="scanny-rl-dataset.csv"',
      );
      res.send(serializeDatasetToCsv(rows));
      return;
    }

    if (format === "json") {
      res.json({ count: rows.length, rows });
      return;
    }

    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="scanny-rl-dataset.jsonl"',
    );
    res.send(serializeDatasetToJsonl(rows));
  },
);

/** Point-in-time quote trail for hindsight exit labels; no future prices are attached to rows. */
router.get(
  "/admin/trading/reward-positions",
  requireDatasetAccess,
  async (req, res): Promise<void> => {
    const since = typeof req.query["since"] === "string" ? new Date(req.query["since"]) : null;
    const until = typeof req.query["until"] === "string" ? new Date(req.query["until"]) : null;
    if (!since || !until || !Number.isFinite(since.getTime()) || !Number.isFinite(until.getTime()) ||
        since >= until || until.getTime() - since.getTime() > 31 * 86400_000) {
      res.status(400).json({ error: "A valid window of at most 31 days is required" }); return;
    }
    const positions = (await getAllWalletPositions())
      .filter((position) => position.status === "closed" && position.closedAt &&
        position.closedAt >= since && position.closedAt < until)
      .sort((a, b) => a.closedAt!.getTime() - b.closedAt!.getTime());
    if (positions.length > 10_000) {
      res.status(413).json({ error: "Too many closed positions; use a shorter window" }); return;
    }
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.send(positions.map((position) => JSON.stringify({
      wallet_address: position.walletAddress,
      mint: position.mint,
      call_id: position.matchedCallId,
      position_first_buy_at: position.firstBuyAt.toISOString(),
      closed_at: position.closedAt!.toISOString(),
      status: position.status,
      trade_count_buys: position.numBuys,
      trade_count_sells: position.numSells,
      total_buy_sol: position.totalBuySol,
      total_sell_sol: position.totalSellSol,
      realized_pnl_sol: position.realizedPnlSol,
      total_fee_lamports: position.totalFeeLamports,
    })).join("\n") + (positions.length ? "\n" : ""));
  },
);

router.get(
  "/admin/trading/exit-quotes",
  requireDatasetAccess,
  async (req, res): Promise<void> => {
    const since = typeof req.query["since"] === "string" ? new Date(req.query["since"]) : null;
    const until = typeof req.query["until"] === "string" ? new Date(req.query["until"]) : null;
    if (!since || !until || !Number.isFinite(since.getTime()) || !Number.isFinite(until.getTime()) ||
        since >= until || until.getTime() - since.getTime() > 31 * 86400_000) {
      res.status(400).json({ error: "A valid window of at most 31 days is required" }); return;
    }
    const limit = Math.min(10_000, Math.max(1, Number(req.query["limit"]) || 10_000));
    const [quotes, positions, buys] = await Promise.all([
      db.select().from(tradingPositionQuotesTable)
        .where(and(gte(tradingPositionQuotesTable.capturedAt, since),
          lte(tradingPositionQuotesTable.capturedAt, until)))
        .orderBy(asc(tradingPositionQuotesTable.capturedAt)).limit(limit),
      getAllWalletPositions(),
      db.select({ walletAddress: tradingWalletTradesTable.walletAddress,
        mint: tradingWalletTradesTable.mint, blockTime: tradingWalletTradesTable.blockTime,
        effectivePriceUsd: tradingWalletTradesTable.effectivePriceUsd })
        .from(tradingWalletTradesTable).where(eq(tradingWalletTradesTable.side, "buy")),
    ]);
    const byPosition = new Map(positions.map((position) => [
      `${position.walletAddress}:${position.mint}:${position.firstBuyAt.toISOString()}`, position,
    ]));
    const firstBuyPrice = new Map(buys.map((buy) => [
      `${buy.walletAddress}:${buy.mint}:${buy.blockTime.toISOString()}`, buy.effectivePriceUsd,
    ]));
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.send(quotes.map((quote) => {
      const position = byPosition.get(`${quote.walletAddress}:${quote.mint}:${quote.positionFirstBuyAt.toISOString()}`);
      return JSON.stringify({
        quote_id: quote.id,
        call_id: position?.matchedCallId ?? null,
        wallet_address: quote.walletAddress,
        mint: quote.mint,
        position_first_buy_at: quote.positionFirstBuyAt.toISOString(),
        captured_at: quote.capturedAt.toISOString(),
        price_usd: quote.priceUsd,
        liquidity_usd: quote.liquidityUsd,
        pair_address: quote.pairAddress,
        first_buy_price_usd: firstBuyPrice.get(`${quote.walletAddress}:${quote.mint}:${quote.positionFirstBuyAt.toISOString()}`) ?? null,
        closed_at: position?.closedAt?.toISOString() ?? null,
      });
    }).join("\n") + (quotes.length ? "\n" : ""));
  },
);

router.post(
  "/admin/trading/poll",
  requireSameOrigin,
  requireAdminRole("team"),
  async (_req, res): Promise<void> => {
    const [walletResult, outcomeResult] = await Promise.all([
      pollTradingWalletsOnce(),
      pollCallOutcomesOnce(),
    ]);
    res.json({
      wallet: walletResult,
      outcomes: outcomeResult,
    });
  },
);

export default router;
