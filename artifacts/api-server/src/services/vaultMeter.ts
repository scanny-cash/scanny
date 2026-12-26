import { TREASURY_WALLET_ADDRESS } from "./treasuryConstants";

const SOL_LAMPORTS = 1_000_000_000;
const WSOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const DEFAULT_GOAL_USD = 10_000;
const CACHE_TTL_MS = 20_000;

export interface VaultMeterSnapshot {
  walletAddress: string;
  solscanUrl: string;
  goalUsd: number;
  totalUsd: number;
  remainingUsd: number;
  progressPct: number;
  reached: boolean;
  solBalance: number;
  solPriceUsd: number;
  solUsd: number;
  stableUsd: number;
  updatedAt: string;
  stale: boolean;
}

type RpcEnvelope<T> = {
  result?: T;
  error?: { message?: string };
};

type TokenAccountsResult = {
  value?: Array<{
    account?: {
      data?: {
        parsed?: {
          info?: {
            mint?: string;
            tokenAmount?: {
              uiAmount?: number | null;
              uiAmountString?: string;
            };
          };
        };
      };
    };
  }>;
};

let cached: { key: string; snapshot: VaultMeterSnapshot; expiresAt: number } | null = null;
let inflight: Promise<VaultMeterSnapshot> | null = null;

export function getVaultWalletAddress(): string {
  const configured = process.env["VAULT_WALLET_ADDRESS"]?.trim();
  return configured || TREASURY_WALLET_ADDRESS;
}

export function getVaultGoalUsd(): number {
  const parsed = Number(process.env["VAULT_GOAL_USD"]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_GOAL_USD;
}

function getRpcUrl(): string {
  return process.env["SOLANA_RPC_URL"]?.trim() || "https://api.mainnet-beta.solana.com";
}

async function rpcCall<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(getRpcUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(12_000),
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

async function fetchSolPriceUsd(): Promise<number> {
  const response = await fetch(
    `https://api.dexscreener.com/latest/dex/tokens/${WSOL_MINT}`,
    { signal: AbortSignal.timeout(10_000) },
  );
  if (!response.ok) {
    throw new Error(`DexScreener SOL price returned HTTP ${response.status}`);
  }
  const payload = (await response.json()) as {
    pairs?: Array<{
      chainId?: string;
      priceUsd?: string | number;
      liquidity?: { usd?: number };
    }>;
  };
  const pairs = Array.isArray(payload.pairs) ? payload.pairs : [];
  const best = pairs
    .filter(
      (pair) =>
        pair.chainId === "solana" &&
        Number.isFinite(Number(pair.priceUsd)) &&
        Number(pair.priceUsd) > 0 &&
        Number(pair.liquidity?.usd ?? 0) > 0,
    )
    .sort((a, b) => Number(b.liquidity?.usd ?? 0) - Number(a.liquidity?.usd ?? 0))[0];
  const price = Number(best?.priceUsd);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("SOL price unavailable");
  }
  return price;
}

function sumKnownTokens(result: TokenAccountsResult | null): { wsol: number; stableUsd: number } {
  let wsol = 0;
  let stableUsd = 0;
  for (const item of result?.value ?? []) {
    const info = item.account?.data?.parsed?.info;
    const mint = info?.mint;
    const raw =
      info?.tokenAmount?.uiAmountString !== undefined
        ? Number(info.tokenAmount.uiAmountString)
        : Number(info?.tokenAmount?.uiAmount ?? 0);
    if (!Number.isFinite(raw) || raw <= 0) continue;
    if (mint === WSOL_MINT) wsol += raw;
    else if (mint === USDC_MINT || mint === USDT_MINT) stableUsd += raw;
  }
  return { wsol, stableUsd };
}

export async function fetchVaultMeterSnapshot(): Promise<VaultMeterSnapshot> {
  const walletAddress = getVaultWalletAddress();
  const goalUsd = getVaultGoalUsd();

  const [balanceRes, splTokens, token2022Tokens, solPriceUsd] = await Promise.all([
    rpcCall<{ value: number }>("getBalance", [walletAddress, { commitment: "confirmed" }]),
    rpcCall<TokenAccountsResult>("getTokenAccountsByOwner", [
      walletAddress,
      { programId: SPL_TOKEN_PROGRAM },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]),
    rpcCall<TokenAccountsResult>("getTokenAccountsByOwner", [
      walletAddress,
      { programId: TOKEN_2022_PROGRAM },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]).catch(() => null),
    fetchSolPriceUsd(),
  ]);

  const nativeSol = Math.max(0, Number(balanceRes?.value ?? 0)) / SOL_LAMPORTS;
  const spl = sumKnownTokens(splTokens);
  const t22 = sumKnownTokens(token2022Tokens);

  const solBalance = nativeSol + spl.wsol + t22.wsol;
  const solUsd = solBalance * solPriceUsd;
  const stableUsd = spl.stableUsd + t22.stableUsd;
  const totalUsd = solUsd + stableUsd;
  const remainingUsd = Math.max(0, goalUsd - totalUsd);
  const progressPct = Math.min(100, Math.max(0, (totalUsd / goalUsd) * 100));

  return {
    walletAddress,
    solscanUrl: `https://solscan.io/account/${walletAddress}`,
    goalUsd,
    totalUsd: Number(totalUsd.toFixed(2)),
    remainingUsd: Number(remainingUsd.toFixed(2)),
    progressPct: Number(progressPct.toFixed(2)),
    reached: totalUsd >= goalUsd,
    solBalance: Number(solBalance.toFixed(4)),
    solPriceUsd: Number(solPriceUsd.toFixed(2)),
    solUsd: Number(solUsd.toFixed(2)),
    stableUsd: Number(stableUsd.toFixed(2)),
    updatedAt: new Date().toISOString(),
    stale: false,
  };
}

export async function getVaultMeterSnapshot(): Promise<VaultMeterSnapshot> {
  const key = `${getVaultWalletAddress()}:${getVaultGoalUsd()}`;
  const now = Date.now();
  if (cached && cached.key === key && cached.expiresAt > now) {
    return cached.snapshot;
  }
  if (!inflight) {
    inflight = fetchVaultMeterSnapshot()
      .then((snapshot) => {
        cached = { key, snapshot, expiresAt: Date.now() + CACHE_TTL_MS };
        return snapshot;
      })
      .catch((error) => {
        if (cached && cached.key === key) {
          return { ...cached.snapshot, stale: true };
        }
        throw error;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export function resetVaultMeterCacheForTests(): void {
  cached = null;
  inflight = null;
}
