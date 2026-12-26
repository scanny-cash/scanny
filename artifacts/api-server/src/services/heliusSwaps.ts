import { decodeBase58 } from "./adminWalletAuth";

// Anchor events from https://github.com/pump-fun/pump-public-docs/tree/main/idl
// pump.json TradeEvent and pump_amm.json BuyEvent / SellEvent.
const CURVE = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const AMM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const TRADE = Buffer.from([189, 219, 127, 211, 78, 230, 97, 238]);
const BUY = Buffer.from([103, 244, 82, 31, 44, 245, 119, 119]);
const SELL = Buffer.from([62, 47, 55, 10, 165, 3, 220, 42]);
const WSOL = "So11111111111111111111111111111111111111112";
const NATIVE = Buffer.alloc(32);
const MIN_LAMPORTS = 500_000n; // Same dust floor as tradingWalletWatcher.

interface Balance {
  mint: string;
  owner?: string;
  uiTokenAmount: { decimals: number; amount: string };
}
export interface ChainTx {
  blockTime: number;
  slot: number;
  transactionIndex: number;
  meta: {
    err: unknown;
    logMessages: string[] | null;
    preTokenBalances: Balance[];
    postTokenBalances: Balance[];
  };
}
export interface Swap {
  mint: string;
  blockTime: number;
  slot: number;
  txIndex: number;
  logIndex: number;
  venue: "pump" | "pumpswap";
  buy: boolean;
  priceSol: number;
  quoteLamports: string;
  baseAtoms: string;
  decimals: number;
}

function curveSol(data: Buffer): bigint | null {
  // ix_name is a Borsh string. Each Shareholder is a pubkey plus a u16.
  if (data.length < 299) return null;
  const vector = 295 + data.readUInt32LE(258);
  if (vector + 4 > data.length) return null;
  const quote = vector + 4 + 34 * data.readUInt32LE(vector);
  if (quote + 40 > data.length) return null;
  const key = data.subarray(quote, quote + 32);
  if (!key.equals(NATIVE) && !key.equals(decodeBase58(WSOL)!)) return null;
  const amount = data.readBigUInt64LE(40);
  return amount === data.readBigUInt64LE(quote + 32) ? amount : null;
}

/** Read gross event prices. These are observations, never executable quotes. */
export function decodeSwaps(mint: string, tx: ChainTx): Swap[] {
  const meta = tx.meta;
  if (meta?.err !== null || !meta.logMessages || !meta.preTokenBalances || !meta.postTokenBalances) return [];
  const key = decodeBase58(mint);
  const balances = [...meta.postTokenBalances, ...meta.preTokenBalances];
  const decimals = balances.find(b => b.mint === mint)?.uiTokenAmount.decimals;
  if (key?.length !== 32 || decimals === undefined || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return [];
  const result: Swap[] = [];
  const stack: string[] = [];
  for (const [logIndex, line] of meta.logMessages.entries()) {
    const start = /^Program (\w+) invoke \[(\d+)\]$/.exec(line);
    if (start) {
      if (Number(start[2]) !== stack.length + 1) return [];
      stack.push(start[1]!);
      continue;
    }
    const end = /^Program (\w+) (success|failed:.*)$/.exec(line);
    if (end) {
      if (stack.pop() !== end[1] || end[2] !== "success") return [];
      continue;
    }
    const active = stack.at(-1);
    if ((active !== CURVE && active !== AMM) || !line.startsWith("Program data: ")) continue;
    const data = Buffer.from(line.slice(14), "base64");
    const tag = data.subarray(0, 8);
    let buy: boolean;
    let base: bigint;
    let sol: bigint | null;
    if (active === CURVE) {
      if (!tag.equals(TRADE) || !key.equals(data.subarray(8, 40)) || data.length < 57 || data[56]! > 1) continue;
      buy = data[56] === 1;
      base = data.readBigUInt64LE(48);
      sol = curveSol(data);
    } else {
      if (data.length < 152 || (!tag.equals(BUY) && !tag.equals(SELL))) continue;
      buy = tag.equals(BUY);
      base = data.readBigUInt64LE(16);
      sol = data.readBigUInt64LE(64);
      // Bind the event to this mint and quote, including in routed swaps.
      const pool = data.subarray(120, 152);
      const owner = balances.find(b => b.mint === mint && b.owner && decodeBase58(b.owner)?.equals(pool))?.owner;
      if (!owner || !balances.some(b => b.owner === owner && b.mint === WSOL && b.uiTokenAmount.decimals === 9)) continue;
      const amount = (rows: Balance[]) => rows.find(b => b.owner === owner && b.mint === mint)?.uiTokenAmount.amount;
      const before = amount(meta.preTokenBalances);
      const after = amount(meta.postTokenBalances);
      if (!before || !after || !/^\d+$/.test(before) || !/^\d+$/.test(after) ||
          BigInt(after) - BigInt(before) !== (buy ? -base : base)) continue;
    }
    if (base === 0n || sol === null || sol < MIN_LAMPORTS) continue;
    result.push({ mint, blockTime: tx.blockTime, slot: tx.slot, txIndex: tx.transactionIndex, logIndex,
      venue: active === CURVE ? "pump" : "pumpswap", buy, decimals,
      priceSol: Number(sol) / 1e9 / (Number(base) / 10 ** decimals),
      quoteLamports: String(sol), baseAtoms: String(base) });
  }
  // Discard truncated invocation trees, including unconfirmed partial events.
  return stack.length ? [] : result;
}

export async function fetchSwapPage(url: string, mint: string, from: number, until: number, cursor: string | null) {
  const response = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(12_000), redirect: "error",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransactionsForAddress",
      params: [mint, { transactionDetails: "full", sortOrder: "asc", maxSupportedTransactionVersion: 1,
        limit: 100, commitment: "finalized", paginationToken: cursor ?? undefined,
        filters: { blockTime: { gte: from, lt: until }, status: "succeeded" } }] }),
  });
  if (!response.ok) throw new Error("Helius page unavailable");
  const { result, error } = await response.json() as {
    result?: { data: ChainTx[]; paginationToken?: string | null }; error?: unknown;
  };
  const next = result?.paginationToken ?? null;
  if (error || !Array.isArray(result?.data) || result.data.length > 100 ||
      (next !== null && (typeof next !== "string" || !next || next === cursor || !result.data.length))) {
    throw new Error("Invalid Helius page");
  }
  const swaps = result.data.flatMap(tx => {
    if (![tx.blockTime, tx.slot, tx.transactionIndex].every(Number.isSafeInteger) ||
        tx.blockTime < from || tx.blockTime >= until || !tx.meta || tx.meta.err !== null) {
      throw new Error("Unexpected transaction in Helius page");
    }
    return decodeSwaps(mint, tx);
  });
  return { swaps, next, transactions: result.data.length };
}
