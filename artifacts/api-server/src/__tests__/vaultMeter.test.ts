import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getVaultMeterSnapshot,
  resetVaultMeterCacheForTests,
} from "../services/vaultMeter";
import { TREASURY_WALLET_ADDRESS } from "../services/treasuryConstants";

afterEach(() => {
  resetVaultMeterCacheForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function mockVaultApis({
  lamports,
  usdc = 0,
  usdt = 0,
  wsol = 0,
  solPriceUsd = 200,
}: {
  lamports: number;
  usdc?: number;
  usdt?: number;
  wsol?: number;
  solPriceUsd?: number;
}) {
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const host = new URL(String(input)).hostname;
    if (host === "dexscreener.com" || host.endsWith(".dexscreener.com")) {
      return new Response(
        JSON.stringify({
          pairs: [
            {
              chainId: "solana",
              priceUsd: String(solPriceUsd),
              liquidity: { usd: 50_000_000 },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    const body = JSON.parse(String(init?.body ?? "{}")) as {
      method?: string;
      params?: unknown[];
    };
    if (body.method === "getBalance") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: lamports } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (body.method === "getTokenAccountsByOwner") {
      const filter = body.params?.[1] as { programId?: string } | undefined;
      if (filter?.programId === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") {
        const value = [];
        if (usdc > 0) {
          value.push({
            account: {
              data: {
                parsed: {
                  info: {
                    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                    tokenAmount: { uiAmountString: String(usdc) },
                  },
                },
              },
            },
          });
        }
        if (usdt > 0) {
          value.push({
            account: {
              data: {
                parsed: {
                  info: {
                    mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
                    tokenAmount: { uiAmountString: String(usdt) },
                  },
                },
              },
            },
          });
        }
        if (wsol > 0) {
          value.push({
            account: {
              data: {
                parsed: {
                  info: {
                    mint: "So11111111111111111111111111111111111111112",
                    tokenAmount: { uiAmountString: String(wsol) },
                  },
                },
              },
            },
          });
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("Not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("vault meter service", () => {
  it("computes SOL + WSOL + USDC + USDT value toward the $10,000 goal", async () => {
    mockVaultApis({
      lamports: 10 * 1_000_000_000, // 10 SOL = $2,000
      wsol: 2.5, // $500
      usdc: 1500,
      usdt: 250,
      solPriceUsd: 200,
    });

    const snap = await getVaultMeterSnapshot();
    expect(snap.walletAddress).toBe(TREASURY_WALLET_ADDRESS);
    expect(snap.goalUsd).toBe(10_000);
    expect(snap.solBalance).toBe(12.5);
    expect(snap.solUsd).toBe(2500);
    expect(snap.stableUsd).toBe(1750);
    expect(snap.totalUsd).toBe(4250);
    expect(snap.remainingUsd).toBe(5750);
    expect(snap.progressPct).toBe(42.5);
    expect(snap.reached).toBe(false);
    expect(snap.stale).toBe(false);
  });

  it("marks the vault as reached and caps progress at 100% at or above $10,000", async () => {
    mockVaultApis({
      lamports: 60 * 1_000_000_000, // 60 SOL = $12,000
      usdc: 500,
      solPriceUsd: 200,
    });

    const snap = await getVaultMeterSnapshot();
    expect(snap.totalUsd).toBe(12_500);
    expect(snap.remainingUsd).toBe(0);
    expect(snap.progressPct).toBe(100);
    expect(snap.reached).toBe(true);
  });

  it("respects VAULT_WALLET_ADDRESS and VAULT_GOAL_USD overrides", async () => {
    vi.stubEnv("VAULT_WALLET_ADDRESS", "11111111111111111111111111111111");
    vi.stubEnv("VAULT_GOAL_USD", "20000");
    mockVaultApis({ lamports: 50 * 1_000_000_000, solPriceUsd: 200 });

    const snap = await getVaultMeterSnapshot();
    expect(snap.walletAddress).toBe("11111111111111111111111111111111");
    expect(snap.goalUsd).toBe(20_000);
    expect(snap.progressPct).toBe(50);
    expect(snap.reached).toBe(false);
  });
});
