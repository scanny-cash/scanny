import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeBase58 } from "../services/adminWalletAuth";
import { decodeSwaps, fetchSwapPage, type ChainTx } from "../services/heliusSwaps";
import { entryPriceSource } from "../services/rlDatasetService";

vi.mock("@workspace/db", () => ({ db: {} }));
const mint = "CV7xZTRa6RtoxPdmF7ZijjDq9nML84hGXZXTGW97pump";
const pool = "H6undvr8T4ZCnST1Buk4shdxsdfC7t9keXwUKG1Xw6mP";
const wsol = "So11111111111111111111111111111111111111112";
const amm = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const curve = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
function fixture(program: string, data: Buffer): ChainTx {
  const balances = (amount: string) => [
    { mint, owner: pool, uiTokenAmount: { decimals: 6, amount } },
    { mint: wsol, owner: pool, uiTokenAmount: { decimals: 9, amount: "1000000000" } },
  ];
  return { slot: 12, transactionIndex: 1, blockTime: 1234, meta: {
    err: null, preTokenBalances: balances("3000000"), postTokenBalances: balances("1000000"),
    logMessages: [`Program ${program} invoke [1]`, `Program data: ${data.toString("base64")}`, `Program ${program} success`],
  }};
}
function buy() {
  const b = Buffer.alloc(152);
  b.set([103, 244, 82, 31, 44, 245, 119, 119]);
  b.writeBigUInt64LE(2_000_000n, 16);
  b.writeBigUInt64LE(20_000_000n, 64);
  b.set(decodeBase58(pool)!, 120);
  return b;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("Helius event observations", () => {
  it("normalizes buys and sells and validates the actual pool token flow", () => {
    const tx = fixture(amm, buy());
    expect(decodeSwaps(mint, tx)).toMatchObject([{ buy: true, venue: "pumpswap", priceSol: 0.01 }]);
    const b = buy();
    b.set([62, 47, 55, 10, 165, 3, 220, 42]);
    const sell = fixture(amm, b);
    expect(decodeSwaps(mint, sell)).toEqual([]);
    [sell.meta.preTokenBalances, sell.meta.postTokenBalances] = [sell.meta.postTokenBalances, sell.meta.preTokenBalances];
    expect(decodeSwaps(mint, sell)).toMatchObject([{ buy: false, priceSol: 0.01 }]);
    for (const balance of [...tx.meta.preTokenBalances, ...tx.meta.postTokenBalances]) {
      if (balance.mint === wsol) balance.owner = mint;
    }
    expect(decodeSwaps(mint, tx)).toEqual([]);
  });

  it("checks curve mint and variable-length SOL quote fields", () => {
    const b = Buffer.alloc(410);
    b.set([189, 219, 127, 211, 78, 230, 97, 238]);
    b.set(decodeBase58(mint)!, 8);
    b.writeBigUInt64LE(20_000_000n, 40);
    b.writeBigUInt64LE(2_000_000n, 48);
    b.writeUInt32LE(3, 258);
    b.writeUInt32LE(1, 298);
    b.writeBigUInt64LE(20_000_000n, 368);
    expect(decodeSwaps(mint, fixture(curve, b))).toMatchObject([{ venue: "pump", priceSol: 0.01 }]);
    b[336] = 9;
    expect(decodeSwaps(mint, fixture(curve, b))).toEqual([]);
    b.writeUInt32LE(999, 258);
    expect(decodeSwaps(mint, fixture(curve, b))).toEqual([]);
  });

  it("rejects spoofed, truncated, failed, dust and unrelated events", () => {
    const tx = fixture(amm, buy());
    expect(decodeSwaps(mint, fixture(pool, buy()))).toEqual([]);
    expect(decodeSwaps(pool, tx)).toEqual([]);
    tx.meta.err = {};
    expect(decodeSwaps(mint, tx)).toEqual([]);
    tx.meta.err = null;
    tx.meta.logMessages!.pop();
    expect(decodeSwaps(mint, tx)).toEqual([]);
    const dust = buy();
    dust.writeBigUInt64LE(100n, 64);
    expect(decodeSwaps(mint, fixture(amm, dust))).toEqual([]);
  });

  it("honors fixed half-open windows, resumes pagination and fails closed", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({result: {
      data: [fixture(amm, buy())], paginationToken: "abc",
    }})).mockResolvedValueOnce(Response.json({error: {code: -32015}}))
      .mockResolvedValueOnce(Response.json({result: {data: [fixture(amm, buy())]}}));
    vi.stubGlobal("fetch", request);
    const page = await fetchSwapPage("https://example.org", mint, 1234, 1240, "previous");
    expect(page.next).toBe("abc");
    expect(page.swaps).toHaveLength(1);
    expect(JSON.parse(request.mock.calls[0]![1].body).params[1]).toMatchObject({
      filters: {blockTime: {gte: 1234, lt: 1240}}, paginationToken: "previous",
    });
    await expect(fetchSwapPage("https://example.org", mint, 1234, 1240, "abc")).rejects.toThrow();
    await expect(fetchSwapPage("https://example.org", mint, 1230, 1234, null)).rejects.toThrow();
  });
});

it("credits only matched and timely post-cutover entry prices", () => {
  const calledAt = new Date("2026-12-26T14:00:00Z");
  const call = { mint, guildId: "x", calledAt, entryPriceUsd: 2 };
  const scan = {mint, guildId: "x", scannedAt: calledAt, priceUsd: 2,
    rawSnapshot: {dataSources: ["jupiter", "webacy"]}};
  expect(entryPriceSource(scan, call)).toBe("jupiter");
  expect(entryPriceSource({...scan, priceUsd: 1}, call)).toBeNull();
  expect(entryPriceSource({...scan, guildId: "y"}, call)).toBeNull();
  expect(entryPriceSource({...scan, scannedAt: new Date(+calledAt - 31000)}, call)).toBeNull();
  expect(entryPriceSource({...scan, rawSnapshot: {dataSources: ["jupiter","dexscreener"]}}, call)).toBeNull();
  const old = new Date("2026-12-26T13:46:00Z");
  expect(entryPriceSource({...scan, scannedAt: old}, {...call, calledAt: old})).toBeNull();
});
