import { quotesFor } from "./marketData";
/** Read-only quote trail for real wallet positions and private operator alerts. */
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { tradingPositionAlertsTable, tradingPositionQuotesTable } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { getAllWalletPositions, getConfiguredTradingWallets, type WalletPositionSummary } from "./tradingWalletWatcher";
import { validateDiscordWebhookUrl } from "./monetizationWebhook";

const POLL_MS = 15_000;
type Quote = { mint: string; priceUsd: number; liquidityUsd: number; pairAddress: string | null };
let timer: NodeJS.Timeout | null = null;
let inFlight = false;

export function alertKinds(input: {
  entryPriceUsd: number;
  currentPriceUsd: number;
  peakPriceUsd: number;
  previousLiquidityUsd: number | null;
  liquidityUsd: number;
}): string[] {
  if (input.entryPriceUsd <= 0 || input.currentPriceUsd < 0) return [];
  const multiple = input.currentPriceUsd / input.entryPriceUsd;
  // The fill is the first observed price, including before the first monitoring tick.
  const peakPriceUsd = Math.max(input.entryPriceUsd, input.currentPriceUsd, input.peakPriceUsd);
  const kinds: string[] = [];
  for (const rung of [1.5, 2, 3, 5]) if (multiple >= rung) kinds.push(`tp_${rung}x`);
  if (input.currentPriceUsd <= peakPriceUsd * 0.75) kinds.push("trailing_25pct");
  if (input.previousLiquidityUsd !== null && input.previousLiquidityUsd > 0 &&
      input.liquidityUsd < input.previousLiquidityUsd * 0.6) kinds.push("liquidity_drain_40pct");
  return kinds;
}

export async function fetchQuotes(mints: string[], fetcher = fetch): Promise<Map<string, Quote>> {
  const result = new Map<string, Quote>();
  for (const [mint, item] of await quotesFor(mints, fetcher)) {
    if (item.liquidityUsd) result.set(mint, { mint, priceUsd: item.priceUsd,
      liquidityUsd: item.liquidityUsd, pairAddress: item.pairAddress ?? null });
  }
  return result;
}

function privateAlertPayload(position: WalletPositionSummary, kind: string, multiple: number, quote: Quote) {
  return {
    allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
    embeds: [{
      title: `Scanny position alert · ${kind.replaceAll("_", " ")}`,
      color: kind.startsWith("tp_") ? 0x38ff9c : 0xffa347,
      fields: [
        { name: "Wallet", value: `\`${position.walletAddress}\`` },
        { name: "Mint", value: `\`${position.mint}\`` },
        { name: "Trigger multiple", value: `${multiple.toFixed(2)}×`, inline: true },
        { name: "Liquidity", value: `$${quote.liquidityUsd.toFixed(0)}`, inline: true },
      ],
      footer: { text: "Read-only alert · no trade executed" },
      timestamp: new Date().toISOString(),
    }],
  };
}

async function deliverPendingAlert(position: WalletPositionSummary, kind: string, multiple: number,
  quote: Quote, fetcher = fetch): Promise<boolean> {
  const url = validateDiscordWebhookUrl(process.env["TRADING_ALERT_WEBHOOK_URL"] ?? process.env["TEAM_MONETIZATION_WEBHOOK_URL"]);
  if (!url || !position.avgEntryPriceUsd) return false;
  const response = await fetcher(url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(privateAlertPayload(position, kind, multiple, quote)),
    redirect: "error", signal: AbortSignal.timeout(4_000) });
  if (!response.ok) throw new Error(`Discord alert HTTP ${response.status}`);
  await db.update(tradingPositionAlertsTable).set({ status: "sent", sentAt: new Date() })
    .where(and(eq(tradingPositionAlertsTable.walletAddress, position.walletAddress),
      eq(tradingPositionAlertsTable.mint, position.mint),
      eq(tradingPositionAlertsTable.positionFirstBuyAt, position.firstBuyAt),
      eq(tradingPositionAlertsTable.kind, kind)));
  return true;
}

export async function pollOpenPositionsOnce(fetcher = fetch): Promise<{ positions: number; quotes: number; alerts: number }> {
  if (inFlight) return { positions: 0, quotes: 0, alerts: 0 };
  inFlight = true;
  try {
    const positions = (await getAllWalletPositions()).filter((item) => item.status === "open");
    if (!positions.length) return { positions: 0, quotes: 0, alerts: 0 };
    const quotes = await fetchQuotes([...new Set(positions.map((item) => item.mint))], fetcher);
    let alerts = 0;
    for (const position of positions) {
      const quote = quotes.get(position.mint);
      if (!quote || !position.avgEntryPriceUsd || position.avgEntryPriceUsd <= 0) continue;
      const conditions = and(eq(tradingPositionQuotesTable.walletAddress, position.walletAddress),
        eq(tradingPositionQuotesTable.mint, position.mint),
        eq(tradingPositionQuotesTable.positionFirstBuyAt, position.firstBuyAt));
      const [history] = await db.select({ peakPriceUsd: sql<number>`max(${tradingPositionQuotesTable.priceUsd})`,
        latestLiquidityUsd: sql<number | null>`(array_agg(${tradingPositionQuotesTable.liquidityUsd} order by ${tradingPositionQuotesTable.capturedAt} desc))[1]` })
        .from(tradingPositionQuotesTable).where(conditions);
      const kinds = alertKinds({ entryPriceUsd: position.avgEntryPriceUsd, currentPriceUsd: quote.priceUsd,
        peakPriceUsd: history?.peakPriceUsd ?? quote.priceUsd,
        previousLiquidityUsd: history?.latestLiquidityUsd ?? null, liquidityUsd: quote.liquidityUsd });
      await db.insert(tradingPositionQuotesTable).values({ walletAddress: position.walletAddress, mint: position.mint,
        positionFirstBuyAt: position.firstBuyAt, priceUsd: quote.priceUsd, liquidityUsd: quote.liquidityUsd,
        pairAddress: quote.pairAddress });
      for (const kind of kinds) {
        await db.insert(tradingPositionAlertsTable).values({
          walletAddress: position.walletAddress, mint: position.mint, positionFirstBuyAt: position.firstBuyAt,
          kind, multiple: quote.priceUsd / position.avgEntryPriceUsd,
        }).onConflictDoNothing();
      }
      const pending = await db.select({ kind: tradingPositionAlertsTable.kind,
        multiple: tradingPositionAlertsTable.multiple }).from(tradingPositionAlertsTable)
        .where(and(eq(tradingPositionAlertsTable.walletAddress, position.walletAddress),
          eq(tradingPositionAlertsTable.mint, position.mint),
          eq(tradingPositionAlertsTable.positionFirstBuyAt, position.firstBuyAt),
          eq(tradingPositionAlertsTable.status, "pending")));
      for (const alert of pending) {
        try {
          if (await deliverPendingAlert(position, alert.kind, alert.multiple, quote, fetcher)) alerts += 1;
        } catch { logger.warn("Private position alert delivery failed."); }
      }
    }
    return { positions: positions.length, quotes: quotes.size, alerts };
  } finally { inFlight = false; }
}

export function startOpenPositionMonitor(): void {
  if (timer || getConfiguredTradingWallets().length === 0) return;
  void pollOpenPositionsOnce().catch(() => logger.warn("Open position monitoring poll failed."));
  timer = setInterval(() => { void pollOpenPositionsOnce().catch(() => logger.warn("Open position monitoring poll failed.")); }, POLL_MS);
  timer.unref?.();
}

export function stopOpenPositionMonitor(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
