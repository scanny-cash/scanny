/**
 * Read-Only Trading Wallet Watcher
 * ================================
 * Watches one or more public Solana wallet addresses configured via the
 * `TRADING_WALLET_ADDRESSES` environment variable (comma-separated base58
 * public keys). Never stores or requests private keys and never signs or
 * executes transactions.
 *
 * Uses net SOL (+ WSOL) and SPL token balance deltas from finalized on-chain
 * transactions so swaps are decoded reliably across pump.fun, PumpSwap,
 * Jupiter, Raydium, Meteora, and Orca without relying on per-DEX instruction
 * layouts. Each trade is linked to any matching Scanny call/scan so downstream
 * RL/ML pipelines can compare taken trades vs skipped calls.
 */

import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callsTable,
  tokenScansTable,
  tradingWalletTradesTable,
  tradingWalletWatcherStateTable,
  type TradingWalletTrade,
} from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { isValidSolanaPublicKey } from "./adminWalletAuth";
import { recordOperationSignal } from "./operationsHealth";

const POLL_INTERVAL_MS = 30_000;
const SOL_LAMPORTS = 1_000_000_000;
const WSOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const QUOTE_MINTS = new Set([WSOL_MINT, USDC_MINT, USDT_MINT]);

const MIN_SOL_SWAP_DELTA = 0.0005; // Ignore rent / tiny dust movements
const MIN_STABLE_SWAP_DELTA = 0.1;
const DEFAULT_BACKFILL_SIGNATURES = 50;
const MAX_NEW_SIGNATURES_PER_POLL = 100;
const CALL_MATCH_LOOKBACK_MS = 24 * 60 * 60 * 1000; // Match calls up to 24h before buy
const CALL_MATCH_LOOKAHEAD_MS = 60 * 1000; // Allow 60s clock skew / instant copy-trade
const CLOSED_POSITION_DUST_RATIO = 0.005; // <=0.5% remaining tokens counts as closed

const KNOWN_DEX_PROGRAMS: Record<string, string> = {
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "pump.fun",
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: "pumpswap",
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: "jupiter-v6",
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "raydium-amm",
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: "raydium-clmm",
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: "raydium-cpmm",
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: "meteora-dlmm",
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "orca-whirlpool",
};

type RpcSignature = {
  signature: string;
  slot?: number;
  err: unknown;
  blockTime?: number | null;
};

export type RpcTokenBalance = {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount?: {
    amount?: string;
    decimals?: number;
    uiAmount?: number | null;
    uiAmountString?: string;
  };
};

export type RpcSwapTransaction = {
  slot?: number;
  blockTime?: number | null;
  transaction?: {
    message?: {
      accountKeys?: Array<string | { pubkey?: string }>;
    };
  };
  meta?: {
    err?: unknown;
    fee?: number;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: RpcTokenBalance[];
    postTokenBalances?: RpcTokenBalance[];
  } | null;
};

export interface ParsedWalletSwap {
  side: "buy" | "sell";
  mint: string;
  tokenAmount: number;
  quoteAsset: "SOL" | "USDC" | "USDT";
  quoteAmount: number;
  quoteUsd: number | null;
  effectivePriceUsd: number | null;
  feeLamports: number;
  dexPrograms: string[];
  rawDeltas: {
    nativeSolDelta: number;
    wsolDelta: number;
    totalSolDelta: number;
    usdcDelta: number;
    usdtDelta: number;
    tokenDelta: number;
  };
}

export interface WalletPositionSummary {
  walletAddress: string;
  mint: string;
  status: "open" | "closed";
  matchedCallId: number | null;
  matchedScanId: number | null;
  firstBuyAt: Date;
  lastTradeAt: Date;
  closedAt: Date | null;
  holdDurationSec: number | null;
  entryLatencySec: number | null;
  slippageVsCallPct: number | null;
  numBuys: number;
  numSells: number;
  tokensBought: number;
  tokensSold: number;
  remainingTokens: number;
  totalBuyQuoteUsd: number;
  totalSellQuoteUsd: number;
  totalBuySol: number;
  totalSellSol: number;
  totalFeeLamports: number;
  avgEntryPriceUsd: number | null;
  avgExitPriceUsd: number | null;
  realizedPnlUsd: number | null;
  realizedPnlSol: number | null;
  realizedRoiPct: number | null;
  realizedMultiple: number | null;
  dexPrograms: string[];
}

type RpcEnvelope<T> = {
  result?: T;
  error?: { message?: string };
};

let watcherTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;
let cachedSolPrice: { priceUsd: number; fetchedAt: number } | null = null;

export function getConfiguredTradingWallets(
  raw = process.env["TRADING_WALLET_ADDRESSES"],
): string[] {
  if (!raw || !raw.trim()) return [];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (!isValidSolanaPublicKey(trimmed)) {
      logger.warn(
        { candidateLength: trimmed.length },
        "Ignoring invalid public key in TRADING_WALLET_ADDRESSES",
      );
      continue;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      valid.push(trimmed);
    }
  }
  return valid;
}

function getRpcUrl(): string {
  return process.env["SOLANA_RPC_URL"] || "https://api.mainnet-beta.solana.com";
}

function getBackfillLimit(): number {
  const parsed = Number(process.env["TRADING_WALLET_BACKFILL_LIMIT"]);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 500) {
    return parsed;
  }
  return DEFAULT_BACKFILL_SIGNATURES;
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(getRpcUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Solana RPC returned HTTP ${response.status}`);
  }
  const payload = (await response.json()) as RpcEnvelope<T>;
  if (payload.error) {
    throw new Error(payload.error.message || `Solana RPC ${method} failed`);
  }
  if (payload.result === undefined) {
    throw new Error(`Solana RPC ${method} returned no result`);
  }
  return payload.result;
}

async function getSolPriceUsd(): Promise<number | null> {
  if (cachedSolPrice && Date.now() - cachedSolPrice.fetchedAt < 60_000) {
    return cachedSolPrice.priceUsd;
  }
  try {
    const response = await fetch(
      `https://api.dexscreener.com/latest/dex/tokens/${WSOL_MINT}`,
      { signal: AbortSignal.timeout(10_000) },
    );
    if (!response.ok) return cachedSolPrice?.priceUsd ?? null;
    const payload = (await response.json()) as {
      pairs?: Array<{
        chainId?: string;
        priceUsd?: string;
        liquidity?: { usd?: number };
      }>;
    };
    const bestPair = (payload.pairs ?? [])
      .filter((p) => p.chainId === "solana" && Number(p.priceUsd) > 0)
      .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
    const price = Number(bestPair?.priceUsd);
    if (Number.isFinite(price) && price > 0) {
      cachedSolPrice = { priceUsd: price, fetchedAt: Date.now() };
      return price;
    }
  } catch (err) {
    logger.warn({ err }, "Failed to refresh SOL/USD price for wallet watcher");
  }
  return cachedSolPrice?.priceUsd ?? null;
}

function extractAccountKeys(tx: RpcSwapTransaction): string[] {
  const rawKeys = tx.transaction?.message?.accountKeys ?? [];
  const keys: string[] = [];
  for (const key of rawKeys) {
    if (typeof key === "string") {
      keys.push(key);
    } else if (key && typeof key.pubkey === "string") {
      keys.push(key.pubkey);
    } else {
      keys.push("");
    }
  }
  return keys;
}

function tokenBalanceToUiNumber(balance: RpcTokenBalance): number {
  const uiStr = balance.uiTokenAmount?.uiAmountString;
  if (typeof uiStr === "string" && uiStr.length > 0) {
    const parsed = Number(uiStr);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof balance.uiTokenAmount?.uiAmount === "number") {
    return balance.uiTokenAmount.uiAmount;
  }
  const raw = balance.uiTokenAmount?.amount;
  const decimals = balance.uiTokenAmount?.decimals;
  if (
    typeof raw === "string" &&
    typeof decimals === "number" &&
    Number.isInteger(decimals) &&
    decimals >= 0
  ) {
    const parsed = Number(raw) / 10 ** decimals;
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Pure, DEX-agnostic swap decoder using net SOL/WSOL + SPL balance deltas for
 * `walletAddress`. Returns one entry per traded non-quote SPL token in the tx.
 */
export function parseWalletSwaps(
  transaction: RpcSwapTransaction,
  walletAddress: string,
  solPriceUsd: number | null,
): ParsedWalletSwap[] {
  const meta = transaction.meta;
  if (!meta || meta.err) return [];

  const accountKeys = extractAccountKeys(transaction);
  const walletIndex = accountKeys.indexOf(walletAddress);
  if (walletIndex < 0) return [];

  const feeLamports =
    typeof meta.fee === "number" && Number.isFinite(meta.fee) ? meta.fee : 0;
  const preLamports = meta.preBalances?.[walletIndex] ?? 0;
  const postLamports = meta.postBalances?.[walletIndex] ?? 0;
  // Add back network fee when this wallet paid the tx fee (index 0) so the
  // quote delta reflects the actual swap amount, not gas/priority fees.
  const feeCreditLamports = walletIndex === 0 ? feeLamports : 0;
  const nativeSolDelta =
    (postLamports - preLamports + feeCreditLamports) / SOL_LAMPORTS;

  // Aggregate pre and post SPL token balances per mint for accounts owned by walletAddress.
  const preByMint = new Map<string, number>();
  const postByMint = new Map<string, number>();

  for (const bal of meta.preTokenBalances ?? []) {
    if (bal.owner !== walletAddress || !bal.mint) continue;
    preByMint.set(
      bal.mint,
      (preByMint.get(bal.mint) ?? 0) + tokenBalanceToUiNumber(bal),
    );
  }
  for (const bal of meta.postTokenBalances ?? []) {
    if (bal.owner !== walletAddress || !bal.mint) continue;
    postByMint.set(
      bal.mint,
      (postByMint.get(bal.mint) ?? 0) + tokenBalanceToUiNumber(bal),
    );
  }

  const allMints = new Set<string>([
    ...preByMint.keys(),
    ...postByMint.keys(),
  ]);
  const deltaByMint = new Map<string, number>();
  for (const mint of allMints) {
    const delta = (postByMint.get(mint) ?? 0) - (preByMint.get(mint) ?? 0);
    if (Math.abs(delta) > 1e-12) {
      deltaByMint.set(mint, delta);
    }
  }

  const wsolDelta = deltaByMint.get(WSOL_MINT) ?? 0;
  const totalSolDelta = nativeSolDelta + wsolDelta;
  const usdcDelta = deltaByMint.get(USDC_MINT) ?? 0;
  const usdtDelta = deltaByMint.get(USDT_MINT) ?? 0;

  const nonQuoteDeltas: Array<{ mint: string; delta: number }> = [];
  for (const [mint, delta] of deltaByMint.entries()) {
    if (QUOTE_MINTS.has(mint)) continue;
    nonQuoteDeltas.push({ mint, delta });
  }
  if (nonQuoteDeltas.length === 0) return [];

  const dexPrograms = Array.from(
    new Set(
      accountKeys
        .map((key) => KNOWN_DEX_PROGRAMS[key])
        .filter((name): name is string => Boolean(name)),
    ),
  );

  // Pick quote asset for a given trade direction:
  // buys expect negative quote delta (spent); sells expect positive quote delta (received).
  const selectQuoteForSide = (
    side: "buy" | "sell",
  ): { asset: "SOL" | "USDC" | "USDT"; amount: number } | null => {
    const sign = side === "buy" ? -1 : 1;
    if (usdcDelta * sign >= MIN_STABLE_SWAP_DELTA) {
      return { asset: "USDC", amount: Math.abs(usdcDelta) };
    }
    if (usdtDelta * sign >= MIN_STABLE_SWAP_DELTA) {
      return { asset: "USDT", amount: Math.abs(usdtDelta) };
    }
    if (totalSolDelta * sign >= MIN_SOL_SWAP_DELTA) {
      return { asset: "SOL", amount: Math.abs(totalSolDelta) };
    }
    return null;
  };

  const swaps: ParsedWalletSwap[] = [];
  const buys = nonQuoteDeltas.filter((entry) => entry.delta > 0);
  const sells = nonQuoteDeltas.filter((entry) => entry.delta < 0);

  for (const group of [
    { side: "buy" as const, entries: buys },
    { side: "sell" as const, entries: sells },
  ]) {
    if (group.entries.length === 0) continue;
    const quote = selectQuoteForSide(group.side);
    if (!quote) continue;

    // Split quote evenly if a single tx bought/sold multiple non-quote tokens simultaneously
    const perTokenQuote = quote.amount / group.entries.length;
    for (const entry of group.entries) {
      const tokenAmount = Math.abs(entry.delta);
      if (tokenAmount <= 0) continue;

      const quoteUsd =
        quote.asset === "SOL"
          ? solPriceUsd !== null && solPriceUsd > 0
            ? perTokenQuote * solPriceUsd
            : null
          : perTokenQuote;
      const effectivePriceUsd =
        quoteUsd !== null && tokenAmount > 0 ? quoteUsd / tokenAmount : null;

      swaps.push({
        side: group.side,
        mint: entry.mint,
        tokenAmount,
        quoteAsset: quote.asset,
        quoteAmount: perTokenQuote,
        quoteUsd,
        effectivePriceUsd,
        feeLamports,
        dexPrograms,
        rawDeltas: {
          nativeSolDelta,
          wsolDelta,
          totalSolDelta,
          usdcDelta,
          usdtDelta,
          tokenDelta: entry.delta,
        },
      });
    }
  }

  return swaps;
}

/**
 * Aggregates chronologically ordered trades into round-trip positions using
 * FIFO balance tracking. Partial exits accumulate onto the open position until
 * remaining tokens fall below the dust threshold, after which a new buy opens
 * a fresh position.
 */
export function computeWalletPositions(
  trades: Array<
    Pick<
      TradingWalletTrade,
      | "walletAddress"
      | "mint"
      | "side"
      | "blockTime"
      | "tokenAmount"
      | "quoteAsset"
      | "quoteAmount"
      | "quoteUsd"
      | "feeLamports"
      | "matchedCallId"
      | "matchedScanId"
      | "entryLatencySec"
      | "slippageVsCallPct"
      | "dexPrograms"
    >
  >,
): WalletPositionSummary[] {
  const sorted = [...trades].sort(
    (a, b) => a.blockTime.getTime() - b.blockTime.getTime(),
  );

  type WorkingPosition = {
    walletAddress: string;
    mint: string;
    matchedCallId: number | null;
    matchedScanId: number | null;
    firstBuyAt: Date;
    lastTradeAt: Date;
    closedAt: Date | null;
    entryLatencySec: number | null;
    slippageVsCallPct: number | null;
    numBuys: number;
    numSells: number;
    tokensBought: number;
    tokensSold: number;
    totalBuyQuoteUsd: number;
    totalSellQuoteUsd: number;
    hasAllBuyUsd: boolean;
    hasAllSellUsd: boolean;
    totalBuySol: number;
    totalSellSol: number;
    hasOnlySolQuote: boolean;
    totalFeeLamports: number;
    dexSet: Set<string>;
  };

  const activeByKey = new Map<string, WorkingPosition>();
  const finished: WorkingPosition[] = [];

  for (const trade of sorted) {
    const key = `${trade.walletAddress}:${trade.mint}`;
    let pos = activeByKey.get(key);

    if (trade.side === "buy") {
      if (!pos) {
        pos = {
          walletAddress: trade.walletAddress,
          mint: trade.mint,
          matchedCallId: trade.matchedCallId ?? null,
          matchedScanId: trade.matchedScanId ?? null,
          firstBuyAt: trade.blockTime,
          lastTradeAt: trade.blockTime,
          closedAt: null,
          entryLatencySec: trade.entryLatencySec ?? null,
          slippageVsCallPct: trade.slippageVsCallPct ?? null,
          numBuys: 0,
          numSells: 0,
          tokensBought: 0,
          tokensSold: 0,
          totalBuyQuoteUsd: 0,
          totalSellQuoteUsd: 0,
          hasAllBuyUsd: true,
          hasAllSellUsd: true,
          totalBuySol: 0,
          totalSellSol: 0,
          hasOnlySolQuote: true,
          totalFeeLamports: 0,
          dexSet: new Set(),
        };
        activeByKey.set(key, pos);
      }

      pos.numBuys += 1;
      pos.tokensBought += trade.tokenAmount;
      pos.lastTradeAt = trade.blockTime;
      pos.totalFeeLamports += trade.feeLamports ?? 0;
      if (trade.matchedCallId && !pos.matchedCallId) {
        pos.matchedCallId = trade.matchedCallId;
      }
      if (trade.matchedScanId && !pos.matchedScanId) {
        pos.matchedScanId = trade.matchedScanId;
      }
      if (trade.quoteUsd !== null && trade.quoteUsd !== undefined) {
        pos.totalBuyQuoteUsd += trade.quoteUsd;
      } else {
        pos.hasAllBuyUsd = false;
      }
      if (trade.quoteAsset === "SOL") {
        pos.totalBuySol += trade.quoteAmount;
      } else {
        pos.hasOnlySolQuote = false;
      }
      for (const dex of trade.dexPrograms ?? []) pos.dexSet.add(dex);
    } else if (pos) {
      pos.numSells += 1;
      pos.tokensSold += trade.tokenAmount;
      pos.lastTradeAt = trade.blockTime;
      pos.totalFeeLamports += trade.feeLamports ?? 0;
      if (trade.quoteUsd !== null && trade.quoteUsd !== undefined) {
        pos.totalSellQuoteUsd += trade.quoteUsd;
      } else {
        pos.hasAllSellUsd = false;
      }
      if (trade.quoteAsset === "SOL") {
        pos.totalSellSol += trade.quoteAmount;
      } else {
        pos.hasOnlySolQuote = false;
      }
      for (const dex of trade.dexPrograms ?? []) pos.dexSet.add(dex);

      const remaining = Math.max(0, pos.tokensBought - pos.tokensSold);
      if (
        pos.tokensBought > 0 &&
        remaining <= pos.tokensBought * CLOSED_POSITION_DUST_RATIO
      ) {
        pos.closedAt = trade.blockTime;
        finished.push(pos);
        activeByKey.delete(key);
      }
    }
  }

  const allPositions = [...finished, ...activeByKey.values()];

  return allPositions
    .map((pos): WalletPositionSummary => {
      const remainingTokens = Math.max(0, pos.tokensBought - pos.tokensSold);
      const status: "open" | "closed" = pos.closedAt ? "closed" : "open";
      const avgEntryPriceUsd =
        pos.hasAllBuyUsd && pos.tokensBought > 0
          ? pos.totalBuyQuoteUsd / pos.tokensBought
          : null;
      const avgExitPriceUsd =
        pos.hasAllSellUsd && pos.tokensSold > 0
          ? pos.totalSellQuoteUsd / pos.tokensSold
          : null;
      const soldFraction =
        pos.tokensBought > 0
          ? Math.min(1, pos.tokensSold / pos.tokensBought)
          : 0;
      const costBasisUsdForSold = pos.totalBuyQuoteUsd * soldFraction;
      const realizedPnlUsd =
        pos.numSells > 0 && pos.hasAllBuyUsd && pos.hasAllSellUsd
          ? pos.totalSellQuoteUsd - costBasisUsdForSold
          : null;
      const costBasisSolForSold = pos.totalBuySol * soldFraction;
      const realizedPnlSol =
        pos.numSells > 0 && pos.hasOnlySolQuote
          ? pos.totalSellSol - costBasisSolForSold
          : null;
      const realizedRoiPct =
        realizedPnlUsd !== null && costBasisUsdForSold > 0
          ? (realizedPnlUsd / costBasisUsdForSold) * 100
          : null;
      const realizedMultiple =
        realizedRoiPct !== null ? 1 + realizedRoiPct / 100 : null;
      const holdDurationSec = pos.closedAt
        ? Math.max(0, (pos.closedAt.getTime() - pos.firstBuyAt.getTime()) / 1000)
        : null;

      return {
        walletAddress: pos.walletAddress,
        mint: pos.mint,
        status,
        matchedCallId: pos.matchedCallId,
        matchedScanId: pos.matchedScanId,
        firstBuyAt: pos.firstBuyAt,
        lastTradeAt: pos.lastTradeAt,
        closedAt: pos.closedAt,
        holdDurationSec,
        entryLatencySec: pos.entryLatencySec,
        slippageVsCallPct: pos.slippageVsCallPct,
        numBuys: pos.numBuys,
        numSells: pos.numSells,
        tokensBought: pos.tokensBought,
        tokensSold: pos.tokensSold,
        remainingTokens,
        totalBuyQuoteUsd: pos.totalBuyQuoteUsd,
        totalSellQuoteUsd: pos.totalSellQuoteUsd,
        totalBuySol: pos.totalBuySol,
        totalSellSol: pos.totalSellSol,
        totalFeeLamports: pos.totalFeeLamports,
        avgEntryPriceUsd,
        avgExitPriceUsd,
        realizedPnlUsd,
        realizedPnlSol,
        realizedRoiPct,
        realizedMultiple,
        dexPrograms: Array.from(pos.dexSet),
      };
    })
    .sort((a, b) => b.firstBuyAt.getTime() - a.firstBuyAt.getTime());
}

async function matchTradeContext(
  walletAddress: string,
  mint: string,
  side: "buy" | "sell",
  blockTime: Date,
  effectivePriceUsd: number | null,
): Promise<{
  matchedCallId: number | null;
  matchedScanId: number | null;
  entryLatencySec: number | null;
  slippageVsCallPct: number | null;
}> {
  if (side === "sell") {
    const [priorBuy] = await db
      .select({
        matchedCallId: tradingWalletTradesTable.matchedCallId,
        matchedScanId: tradingWalletTradesTable.matchedScanId,
      })
      .from(tradingWalletTradesTable)
      .where(
        and(
          eq(tradingWalletTradesTable.walletAddress, walletAddress),
          eq(tradingWalletTradesTable.mint, mint),
          eq(tradingWalletTradesTable.side, "buy"),
          lte(tradingWalletTradesTable.blockTime, blockTime),
        ),
      )
      .orderBy(desc(tradingWalletTradesTable.blockTime))
      .limit(1);

    return {
      matchedCallId: priorBuy?.matchedCallId ?? null,
      matchedScanId: priorBuy?.matchedScanId ?? null,
      entryLatencySec: null,
      slippageVsCallPct: null,
    };
  }

  const windowStart = new Date(blockTime.getTime() - CALL_MATCH_LOOKBACK_MS);
  const windowEnd = new Date(blockTime.getTime() + CALL_MATCH_LOOKAHEAD_MS);

  const [matchedCall] = await db
    .select()
    .from(callsTable)
    .where(
      and(
        eq(callsTable.mint, mint),
        gte(callsTable.calledAt, windowStart),
        lte(callsTable.calledAt, windowEnd),
      ),
    )
    .orderBy(desc(callsTable.calledAt))
    .limit(1);

  const scanRefTime = matchedCall ? matchedCall.calledAt : blockTime;
  const [matchedScan] = await db
    .select({ id: tokenScansTable.id })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, mint),
        lte(tokenScansTable.scannedAt, new Date(scanRefTime.getTime() + 15_000)),
      ),
    )
    .orderBy(desc(tokenScansTable.scannedAt))
    .limit(1);

  const entryLatencySec = matchedCall
    ? (blockTime.getTime() - matchedCall.calledAt.getTime()) / 1000
    : null;
  const slippageVsCallPct =
    matchedCall &&
    effectivePriceUsd !== null &&
    matchedCall.entryPriceUsd > 0
      ? ((effectivePriceUsd - matchedCall.entryPriceUsd) /
          matchedCall.entryPriceUsd) *
        100
      : null;

  return {
    matchedCallId: matchedCall?.id ?? null,
    matchedScanId: matchedScan?.id ?? null,
    entryLatencySec,
    slippageVsCallPct,
  };
}

async function fetchNewSignaturesForWallet(
  walletAddress: string,
  lastSignature: string | null,
  backfillCompleted: boolean,
): Promise<{
  signatures: RpcSignature[];
  newestSignature: string | null;
}> {
  const limit = backfillCompleted
    ? MAX_NEW_SIGNATURES_PER_POLL
    : getBackfillLimit();
  if (limit <= 0 && !backfillCompleted) {
    const head = await rpc<RpcSignature[]>("getSignaturesForAddress", [
      walletAddress,
      { limit: 1, commitment: "finalized" },
    ]);
    return {
      signatures: [],
      newestSignature: head[0]?.signature ?? lastSignature,
    };
  }

  const params: Record<string, unknown> = {
    limit: Math.min(limit, 100),
    commitment: "finalized",
  };
  if (lastSignature) {
    params["until"] = lastSignature;
  }

  const page = await rpc<RpcSignature[]>("getSignaturesForAddress", [
    walletAddress,
    params,
  ]);

  if (page.length === 0) {
    return { signatures: [], newestSignature: lastSignature };
  }

  // Process oldest -> newest so buys are persisted before sells in the same batch.
  const ordered = [...page].reverse();
  return {
    signatures: ordered,
    newestSignature: page[0]?.signature ?? lastSignature,
  };
}

async function pollSingleWallet(walletAddress: string): Promise<number> {
  const [state] = await db
    .select()
    .from(tradingWalletWatcherStateTable)
    .where(eq(tradingWalletWatcherStateTable.walletAddress, walletAddress))
    .limit(1);

  const { signatures, newestSignature } = await fetchNewSignaturesForWallet(
    walletAddress,
    state?.lastSignature ?? null,
    state?.backfillCompleted ?? false,
  );

  let recordedCount = 0;
  let solPriceUsd: number | null = null;

  for (const sig of signatures) {
    if (sig.err) continue;

    const tx = await rpc<RpcSwapTransaction | null>("getTransaction", [
      sig.signature,
      {
        encoding: "jsonParsed",
        commitment: "finalized",
        maxSupportedTransactionVersion: 0,
      },
    ]);
    if (!tx || tx.meta?.err) continue;

    if (solPriceUsd === null) {
      solPriceUsd = await getSolPriceUsd();
    }

    const swaps = parseWalletSwaps(tx, walletAddress, solPriceUsd);
    if (swaps.length === 0) continue;

    const blockTime = tx.blockTime
      ? new Date(tx.blockTime * 1000)
      : sig.blockTime
        ? new Date(sig.blockTime * 1000)
        : new Date();

    for (const swap of swaps) {
      const match = await matchTradeContext(
        walletAddress,
        swap.mint,
        swap.side,
        blockTime,
        swap.effectivePriceUsd,
      );

      const inserted = await db
        .insert(tradingWalletTradesTable)
        .values({
          walletAddress,
          transactionSignature: sig.signature,
          slot: tx.slot ?? sig.slot ?? null,
          blockTime,
          side: swap.side,
          mint: swap.mint,
          tokenAmount: swap.tokenAmount,
          quoteAsset: swap.quoteAsset,
          quoteAmount: swap.quoteAmount,
          quoteUsd: swap.quoteUsd,
          effectivePriceUsd: swap.effectivePriceUsd,
          feeLamports: swap.feeLamports,
          matchedCallId: match.matchedCallId,
          matchedScanId: match.matchedScanId,
          entryLatencySec: match.entryLatencySec,
          slippageVsCallPct: match.slippageVsCallPct,
          dexPrograms: swap.dexPrograms,
          rawDeltas: swap.rawDeltas,
        })
        .onConflictDoNothing()
        .returning({ id: tradingWalletTradesTable.id });

      if (inserted.length > 0) {
        recordedCount += 1;
      }
    }
  }

  await db
    .insert(tradingWalletWatcherStateTable)
    .values({
      walletAddress,
      lastSignature: newestSignature,
      backfillCompleted: true,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: tradingWalletWatcherStateTable.walletAddress,
      set: {
        lastSignature: newestSignature,
        backfillCompleted: true,
        updatedAt: new Date(),
      },
    });

  return recordedCount;
}

export async function pollTradingWalletsOnce(): Promise<{
  walletsPolled: number;
  tradesRecorded: number;
}> {
  const wallets = getConfiguredTradingWallets();
  if (wallets.length === 0) {
    return { walletsPolled: 0, tradesRecorded: 0 };
  }
  if (pollInFlight) {
    return { walletsPolled: 0, tradesRecorded: 0 };
  }

  pollInFlight = true;
  let tradesRecorded = 0;
  try {
    for (const wallet of wallets) {
      tradesRecorded += await pollSingleWallet(wallet);
    }
    recordOperationSignal("tradingWalletWatcher", true);
    if (tradesRecorded > 0) {
      logger.info(
        { walletsPolled: wallets.length, tradesRecorded },
        "Recorded new trading wallet swaps",
      );
    }
    return { walletsPolled: wallets.length, tradesRecorded };
  } catch (err) {
    recordOperationSignal(
      "tradingWalletWatcher",
      false,
      "Trading wallet watcher polling failed.",
    );
    logger.warn({ err }, "Trading wallet watcher poll failed");
    throw err;
  } finally {
    pollInFlight = false;
  }
}

export function startTradingWalletWatcher(): void {
  if (watcherTimer) return;
  const wallets = getConfiguredTradingWallets();
  if (wallets.length === 0) {
    logger.info(
      "TRADING_WALLET_ADDRESSES is not set; trading wallet watcher is idle",
    );
    return;
  }

  logger.info(
    { walletCount: wallets.length },
    "Starting read-only trading wallet watcher",
  );
  void pollTradingWalletsOnce().catch(() => {});
  watcherTimer = setInterval(() => {
    void pollTradingWalletsOnce().catch(() => {});
  }, POLL_INTERVAL_MS);
  watcherTimer.unref?.();
}

export function stopTradingWalletWatcher(): void {
  if (!watcherTimer) return;
  clearInterval(watcherTimer);
  watcherTimer = null;
}

export async function getAllWalletPositions(
  walletAddress?: string,
): Promise<WalletPositionSummary[]> {
  const rows = walletAddress
    ? await db
        .select()
        .from(tradingWalletTradesTable)
        .where(eq(tradingWalletTradesTable.walletAddress, walletAddress))
        .orderBy(asc(tradingWalletTradesTable.blockTime))
    : await db
        .select()
        .from(tradingWalletTradesTable)
        .orderBy(asc(tradingWalletTradesTable.blockTime));

  return computeWalletPositions(rows);
}
