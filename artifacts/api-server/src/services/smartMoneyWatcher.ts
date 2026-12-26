/** Public-key-only Solana smart-money watcher using the existing balance-delta swap parser. */
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@workspace/db";
import { smartMoneySwapsTable, smartMoneyWatcherStateTable, type SmartMoneySwap } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { isValidSolanaPublicKey } from "./adminWalletAuth";
import { parseWalletSwaps, rpc, type RpcSwapTransaction } from "./tradingWalletWatcher";

type Signature = { signature: string; err: unknown; blockTime?: number | null };
const POLL_MS = 30_000;
let timer: NodeJS.Timeout | null = null;
let inFlight = false;

export function getConfiguredSmartMoneyWallets(raw = process.env["SMART_MONEY_WALLET_ADDRESSES"]): string[] {
  return [...new Set((raw ?? "").split(/[\s,;]+/).map((value) => value.trim())
    .filter((value) => value && isValidSolanaPublicKey(value)))];
}

export function calculateSmartMoneyConfluence(
  swaps: Array<Pick<SmartMoneySwap, "walletAddress" | "blockTime" | "side" | "quoteAsset" | "quoteAmount"> &
    { createdAt?: Date }>,
  at: Date,
) {
  const atMs = at.getTime();
  const hour = swaps.filter((swap) => swap.blockTime.getTime() <= atMs &&
    (swap.createdAt?.getTime() ?? swap.blockTime.getTime()) <= atMs &&
    swap.blockTime.getTime() > atMs - 3600_000);
  const buyers1h = new Set(hour.filter((swap) => swap.side === "buy").map((swap) => swap.walletAddress));
  const buyers5m = new Set(hour.filter((swap) => swap.side === "buy" && swap.blockTime.getTime() > atMs - 300_000)
    .map((swap) => swap.walletAddress));
  const netSol1h = hour.reduce((sum, swap) => swap.quoteAsset === "SOL"
    ? sum + (swap.side === "buy" ? swap.quoteAmount : -swap.quoteAmount) : sum, 0);
  return { walletsInMint5m: buyers5m.size, walletsInMint1h: buyers1h.size, netSol1h };
}

export async function getSmartMoneyConfluence(mint: string, at: Date) {
  const rows = await db.select().from(smartMoneySwapsTable).where(and(
    eq(smartMoneySwapsTable.mint, mint),
    gte(smartMoneySwapsTable.blockTime, new Date(at.getTime() - 3600_000)),
    lte(smartMoneySwapsTable.blockTime, at),
    lte(smartMoneySwapsTable.createdAt, at),
  ));
  return calculateSmartMoneyConfluence(rows, at);
}

async function signaturesSince(walletAddress: string, lastSignature: string | null, initialLimit: number): Promise<Signature[]> {
  if (!lastSignature) {
    return rpc<Signature[]>("getSignaturesForAddress", [walletAddress, { limit: initialLimit, commitment: "finalized" }]);
  }
  const gathered: Signature[] = [];
  let before: string | undefined;
  while (true) {
    const page = await rpc<Signature[]>("getSignaturesForAddress", [walletAddress,
      { limit: 100, until: lastSignature, ...(before ? { before } : {}), commitment: "finalized" }]);
    gathered.push(...page);
    if (page.length < 100) break;
    if (gathered.length >= 500) throw new Error("Smart-money wallet exceeded bounded signature window");
    before = page.at(-1)?.signature;
  }
  return gathered;
}

async function pollWallet(walletAddress: string): Promise<number> {
  const [state] = await db.select().from(smartMoneyWatcherStateTable)
    .where(eq(smartMoneyWatcherStateTable.walletAddress, walletAddress)).limit(1);
  const rawLimit = Number(process.env["SMART_MONEY_BACKFILL_LIMIT"] ?? 50);
  const initialLimit = Number.isInteger(rawLimit) && rawLimit >= 0 && rawLimit <= 100 ? rawLimit : 50;
  const signatures = await signaturesSince(walletAddress, state?.lastSignature ?? null, initialLimit || 1);
  const newestSignature = signatures[0]?.signature ?? state?.lastSignature ?? null;
  let recorded = 0;
  if (state || initialLimit > 0) {
    for (const sig of signatures.reverse()) {
      if (sig.err) continue;
      const tx = await rpc<RpcSwapTransaction | null>("getTransaction", [sig.signature,
        { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 1 }]);
      if (!tx || tx.meta?.err) continue;
      const blockSeconds = tx.blockTime ?? sig.blockTime;
      if (!blockSeconds) continue;
      const blockTime = new Date(blockSeconds * 1000);
      for (const swap of parseWalletSwaps(tx, walletAddress, null)) {
        const inserted = await db.insert(smartMoneySwapsTable).values({
          walletAddress, transactionSignature: sig.signature, blockTime,
          side: swap.side, mint: swap.mint, tokenAmount: swap.tokenAmount,
          quoteAsset: swap.quoteAsset, quoteAmount: swap.quoteAmount,
        }).onConflictDoNothing().returning({ id: smartMoneySwapsTable.id });
        recorded += inserted.length;
      }
    }
  }
  await db.insert(smartMoneyWatcherStateTable).values({ walletAddress, lastSignature: newestSignature,
    backfillCompleted: true, updatedAt: new Date() }).onConflictDoUpdate({
    target: smartMoneyWatcherStateTable.walletAddress,
    set: { lastSignature: newestSignature, backfillCompleted: true, updatedAt: new Date() },
  });
  return recorded;
}

export async function pollSmartMoneyOnce(): Promise<{ wallets: number; swaps: number }> {
  if (inFlight) return { wallets: 0, swaps: 0 };
  const wallets = getConfiguredSmartMoneyWallets();
  if (!wallets.length) return { wallets: 0, swaps: 0 };
  inFlight = true;
  try {
    let swaps = 0;
    for (const wallet of wallets) swaps += await pollWallet(wallet);
    return { wallets: wallets.length, swaps };
  } finally { inFlight = false; }
}

export function startSmartMoneyWatcher(): void {
  if (timer || !getConfiguredSmartMoneyWallets().length) return;
  void pollSmartMoneyOnce().catch(() => logger.warn("Smart-money watcher poll failed."));
  timer = setInterval(() => { void pollSmartMoneyOnce().catch(() => logger.warn("Smart-money watcher poll failed.")); }, POLL_MS);
  timer.unref?.();
}
