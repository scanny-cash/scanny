import { describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

vi.mock("@workspace/db", () => ({ db: {} }));

import {
  computeWalletPositions,
  getConfiguredTradingWallets,
  parseWalletSwaps,
  type RpcSwapTransaction,
} from "../services/tradingWalletWatcher";
import { summarizeTradingDay } from "../services/tradingDailyDigest";
import { selectDueCallHorizons } from "../services/callOutcomeTracker";
import {
  buildRlDecisionDataset,
  serializeDatasetToCsv,
  serializeDatasetToJsonl,
} from "../services/rlDatasetService";
import { calculateSmartMoneyConfluence } from "../services/smartMoneyWatcher";
import { calculatePriorCallerStats, postPrivateTraderSignal } from "../services/privateTraderSignal";

const WALLET = "5oNDL3swdJJF1g9DzJiZ4ynHXgszjAEpUkxVYejchzrY";
const TOKEN_A = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const JUP_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

describe("read-only trading wallet swap parser", () => {
  it("parses a SOL-quoted buy and credits back transaction fee lamports", () => {
    const tx: RpcSwapTransaction = {
      slot: 123456,
      blockTime: 1_760_000_000,
      transaction: {
        message: {
          accountKeys: [WALLET, PUMP_PROGRAM],
        },
      },
      meta: {
        err: null,
        fee: 1_005_000, // 0.001005 SOL total fee + priority fee
        preBalances: [5_000_000_000, 0],
        // Wallet spent 1.0 SOL on swap + 0.001005 SOL on fee
        postBalances: [3_998_995_000, 0],
        preTokenBalances: [],
        postTokenBalances: [
          {
            accountIndex: 2,
            mint: TOKEN_A,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "1000000", decimals: 6 },
          },
        ],
      },
    };

    const swaps = parseWalletSwaps(tx, WALLET, 200);
    expect(swaps).toHaveLength(1);
    expect(swaps[0]).toMatchObject({
      side: "buy",
      mint: TOKEN_A,
      tokenAmount: 1_000_000,
      quoteAsset: "SOL",
      feeLamports: 1_005_000,
      dexPrograms: ["pump.fun"],
    });
    expect(swaps[0]!.quoteAmount).toBeCloseTo(1.0, 6);
    expect(swaps[0]!.quoteUsd).toBeCloseTo(200, 4);
    expect(swaps[0]!.effectivePriceUsd).toBeCloseTo(0.0002, 8);
  });

  it("combines WSOL token balance delta with native SOL on a sell", () => {
    const tx: RpcSwapTransaction = {
      transaction: { message: { accountKeys: [WALLET, JUP_PROGRAM] } },
      meta: {
        err: null,
        fee: 500_000,
        preBalances: [2_000_000_000, 0],
        postBalances: [1_999_500_000, 0], // Only paid fee in native SOL
        preTokenBalances: [
          {
            accountIndex: 2,
            mint: TOKEN_A,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "1000000", decimals: 6 },
          },
          {
            accountIndex: 3,
            mint: WSOL,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "0.5", decimals: 9 },
          },
        ],
        postTokenBalances: [
          {
            accountIndex: 2,
            mint: TOKEN_A,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "500000", decimals: 6 },
          },
          {
            accountIndex: 3,
            mint: WSOL,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "1.7", decimals: 9 }, // +1.2 WSOL received
          },
        ],
      },
    };

    const swaps = parseWalletSwaps(tx, WALLET, 200);
    expect(swaps).toHaveLength(1);
    expect(swaps[0]!.side).toBe("sell");
    expect(swaps[0]!.tokenAmount).toBeCloseTo(500_000, 6);
    expect(swaps[0]!.quoteAsset).toBe("SOL");
    expect(swaps[0]!.quoteAmount).toBeCloseTo(1.2, 6);
    expect(swaps[0]!.quoteUsd).toBeCloseTo(240, 4);
    expect(swaps[0]!.dexPrograms).toEqual(["jupiter-v6"]);
  });

  it("parses USDC-quoted swaps and ignores plain token transfers/airdrops and failed txs", () => {
    const usdcBuy: RpcSwapTransaction = {
      transaction: { message: { accountKeys: [WALLET] } },
      meta: {
        err: null,
        fee: 5_000,
        preBalances: [1_000_000_000],
        postBalances: [999_995_000],
        preTokenBalances: [
          {
            accountIndex: 1,
            mint: USDC,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "500", decimals: 6 },
          },
        ],
        postTokenBalances: [
          {
            accountIndex: 1,
            mint: USDC,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "250", decimals: 6 },
          },
          {
            accountIndex: 2,
            mint: TOKEN_A,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "1000", decimals: 6 },
          },
        ],
      },
    };
    const parsed = parseWalletSwaps(usdcBuy, WALLET, 200);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.quoteAsset).toBe("USDC");
    expect(parsed[0]!.quoteUsd).toBeCloseTo(250, 6);

    const airdrop: RpcSwapTransaction = {
      transaction: { message: { accountKeys: [WALLET] } },
      meta: {
        err: null,
        fee: 0,
        preBalances: [1_000_000_000],
        postBalances: [1_000_000_000],
        preTokenBalances: [],
        postTokenBalances: [
          {
            accountIndex: 1,
            mint: TOKEN_A,
            owner: WALLET,
            uiTokenAmount: { uiAmountString: "9999", decimals: 6 },
          },
        ],
      },
    };
    expect(parseWalletSwaps(airdrop, WALLET, 200)).toEqual([]);

    const failed: RpcSwapTransaction = {
      ...usdcBuy,
      meta: { ...usdcBuy.meta!, err: { InstructionError: [0, "Custom"] } },
    };
    expect(parseWalletSwaps(failed, WALLET, 200)).toEqual([]);
  });

  it("validates and deduplicates TRADING_WALLET_ADDRESSES", () => {
    expect(
      getConfiguredTradingWallets(`${WALLET}, not-a-key, ${WALLET} `),
    ).toEqual([WALLET]);
    expect(getConfiguredTradingWallets("")).toEqual([]);
  });
});

describe("FIFO wallet position aggregation", () => {
  it("tracks partial exits, closes on dust threshold, and splits re-entries", () => {
    const t0 = new Date("2026-12-25T10:00:00Z");
    const t1 = new Date("2026-12-25T10:10:00Z");
    const t2 = new Date("2026-12-25T10:30:00Z");
    const t3 = new Date("2026-12-25T12:00:00Z");

    const positions = computeWalletPositions([
      {
        walletAddress: WALLET,
        mint: TOKEN_A,
        side: "buy",
        blockTime: t0,
        tokenAmount: 1000,
        quoteAsset: "SOL",
        quoteAmount: 1.0,
        quoteUsd: 200,
        feeLamports: 100_000,
        matchedCallId: 42,
        matchedScanId: 99,
        entryLatencySec: 18,
        slippageVsCallPct: 4.5,
        dexPrograms: ["pump.fun"],
      },
      {
        walletAddress: WALLET,
        mint: TOKEN_A,
        side: "sell",
        blockTime: t1,
        tokenAmount: 500,
        quoteAsset: "SOL",
        quoteAmount: 1.0,
        quoteUsd: 200,
        feeLamports: 100_000,
        matchedCallId: 42,
        matchedScanId: 99,
        entryLatencySec: null,
        slippageVsCallPct: null,
        dexPrograms: ["pumpswap"],
      },
      {
        walletAddress: WALLET,
        mint: TOKEN_A,
        side: "sell",
        blockTime: t2,
        tokenAmount: 499, // leaves 0.1% dust -> closed
        quoteAsset: "SOL",
        quoteAmount: 1.5,
        quoteUsd: 300,
        feeLamports: 100_000,
        matchedCallId: 42,
        matchedScanId: 99,
        entryLatencySec: null,
        slippageVsCallPct: null,
        dexPrograms: ["pumpswap"],
      },
      {
        walletAddress: WALLET,
        mint: TOKEN_A,
        side: "buy",
        blockTime: t3,
        tokenAmount: 200,
        quoteAsset: "SOL",
        quoteAmount: 0.5,
        quoteUsd: 100,
        feeLamports: 50_000,
        matchedCallId: null,
        matchedScanId: null,
        entryLatencySec: null,
        slippageVsCallPct: null,
        dexPrograms: ["jupiter-v6"],
      },
    ]);

    expect(positions).toHaveLength(2);
    const reentry = positions[0]!; // sorted newest first
    const first = positions[1]!;

    expect(first.status).toBe("closed");
    expect(first.matchedCallId).toBe(42);
    expect(first.numBuys).toBe(1);
    expect(first.numSells).toBe(2);
    expect(first.holdDurationSec).toBe(1800);
    expect(first.realizedPnlUsd).toBeCloseTo(300.2, 1); // $500 proceeds - $199.8 cost basis for 999/1000
    expect(first.realizedMultiple).toBeCloseTo(2.5025, 2);

    expect(reentry.status).toBe("open");
    expect(reentry.matchedCallId).toBeNull();
    expect(reentry.remainingTokens).toBe(200);
  });
});

describe("fixed-horizon counterfactual outcome scheduler", () => {
  it("selects due horizons within maxLagSec and skips captured or stale ones", () => {
    const now = new Date("2026-12-25T12:00:00Z");
    const calls = [
      // Called 6 minutes ago -> 5m is due (lag 1m), 15m not yet due
      {
        id: 1,
        mint: TOKEN_A,
        calledAt: new Date(now.getTime() - 6 * 60_000),
        entryPriceUsd: 0.001,
        entryMarketCapUsd: 100_000,
        athPriceUsd: 0.001,
        athMarketCapUsd: 100_000,
        athMultiplier: 1,
      },
      // Called 70 minutes ago -> 5m & 15m are too stale (>maxLag), 1h is due (lag 10m)
      {
        id: 2,
        mint: TOKEN_A,
        calledAt: new Date(now.getTime() - 70 * 60_000),
        entryPriceUsd: 0.001,
        entryMarketCapUsd: 100_000,
        athPriceUsd: 0.002,
        athMarketCapUsd: 200_000,
        athMultiplier: 2,
      },
    ];

    const due = selectDueCallHorizons(calls, new Set(["1:15m"]), now);
    expect(due.map((d) => `${d.callId}:${d.horizon}`)).toEqual([
      "1:5m",
      "2:1h",
    ]);
  });
});

describe("prior evidence in desk signals and training features", () => {
  const start = Date.parse("2026-12-20T10:00:00Z");
  const day = 86_400_000;
  const time = (offset: number) => new Date(start + offset);
  const call = {
    id: 1, calledAt: time(0), callerId: 7, callerUsername: null, guildId: "g1",
    mint: TOKEN_A, symbol: "A", name: "A", channelId: "c1", messageId: null,
    entryPriceUsd: 1, entryMarketCapUsd: 100, currentPriceUsd: 1, currentMarketCapUsd: 100,
    athPriceUsd: 9, athMarketCapUsd: 900, athMultiplier: 9, currentMultiplier: 1,
    netReturnPct: 0, isFirstCall: true, triggeredVaultBuy: false, lastUpdatedAt: time(2 * day),
  };
  const checkpoint = {
    id: 1, callId: 1, mint: TOKEN_A, horizon: "24h", targetAt: time(day), capturedAt: time(day),
    captureLagSec: 0, priceUsd: 1.5, marketCapUsd: 150, liquidityUsd: 10_000,
    volume5mUsd: null, volume1hUsd: null, returnMultiple: 1.5, returnPct: 50,
    athMultipleSoFar: 1.5, pairDead: false,
  };
  function histories(snapshots: (typeof checkpoint)[], observations: number[], decision = day * 2) {
    const at = time(decision);
    const peaks = observations.map((ms, id) => ({
      id, callId: 1, observedAt: time(ms), priceUsd: 1.5, marketCapUsd: 150, athMultiplier: 1.5,
    }));
    const desk = calculatePriorCallerStats({ at, history: [call], snapshots, peaks, multiCallerCount1h: 0 });
    const [original, row] = buildRlDecisionDataset({
      calls: [call, { ...call, id: 2, calledAt: at }], allCallsForHistory: [call],
      snapshots, peakObservations: peaks, positions: [], scans: [], theses: [],
    });
    expect(row).toMatchObject({
      caller_prior_calls: desk.priorCalls, caller_prior_hits: desk.priorHits,
      caller_prior_hit_rate: desk.priorHitRate, caller_prior_avg_ath: desk.priorAvgAth,
      caller_prior_7d_calls: desk.prior7dCalls, caller_prior_7d_hit_rate: desk.prior7dHitRate,
    });
    return { desk, original };
  }

  it("retains a late raw checkpoint without inventing a historical win or loss", () => {
    const { desk, original } = histories([{ ...checkpoint, capturedAt: time(day + 1), captureLagSec: 0.001 }], []);
    expect(original?.ret_24h_mult).toBe(1.5);
    expect(desk).toMatchObject({ priorCalls: 0, priorHits: 0, priorHitRate: null, priorAvgAth: null });
  });

  it.each([-1, 0, day + 1])("excludes peaks outside the call window at offset %i", offset => {
    expect(histories([], [offset]).desk.priorCalls).toBe(0);
  });

  it("includes either evidence source at exactly 24 hours", () => {
    expect(histories([checkpoint], []).desk.priorHits).toBe(1);
    expect(histories([], [day]).desk.priorHits).toBe(1);
  });

  it("keeps a priced miss when a later peak arrives after expiry", () => {
    const miss = { ...checkpoint, priceUsd: 1, marketCapUsd: 100, athMultipleSoFar: 1, returnMultiple: 1, returnPct: 0 };
    expect(histories([miss], [day + 1]).desk).toMatchObject({
      priorCalls: 1, priorHits: 0, priorHitRate: 0, priorAvgAth: 1, prior7dHitRate: 0,
    });
  });

  it("cuts off evidence at the earlier decision even during an active call", () => {
    expect(histories([checkpoint], [60_001], 60_000).desk.priorHits).toBe(0);
    expect(histories([], [60_000], 60_000).desk.priorHits).toBe(1);
  });

  it.each([{ mint: USDC }, { pairDead: true }, { capturedAt: time(day - 1) }])(
    "rejects an ineligible checkpoint %o", change => {
      expect(histories([{ ...checkpoint, ...change }], []).desk.priorCalls).toBe(0);
    });
});

describe("leak-free RL/ML decision dataset builder", () => {
  it("signs the exact private body and excludes future caller peaks", async () => {
    const at = new Date("2026-12-22T10:00:00Z");
    const stats = calculatePriorCallerStats({
      at, history: [{ id: 1, mint: TOKEN_A, calledAt: new Date(at.getTime() - 86400_000) }],
      snapshots: [],
      peaks: [
        { callId: 1, observedAt: new Date(at.getTime() - 1000), athMultiplier: 2 },
        { callId: 1, observedAt: new Date(at.getTime() + 1000), athMultiplier: 100 },
      ],
      multiCallerCount1h: 0,
    });
    expect(stats.priorAvgAth).toBe(2);
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    const payload = { version: 1, callId: 10, calledAt: at.toISOString(), mint: TOKEN_A };
    expect(await postPrivateTraderSignal(payload as unknown as Parameters<typeof postPrivateTraderSignal>[0], {
      url: "https://example.test/signals", secret: "s".repeat(32), fetch: fetcher,
    })).toBe(true);
    const [, init] = fetcher.mock.calls[0]!;
    const timestamp = init.headers["X-Scanny-Timestamp"];
    expect(init.headers["X-Scanny-Signature"]).toBe(
      createHmac("sha256", "s".repeat(32)).update(`${timestamp}.${init.body}`).digest("hex"),
    );
  });

  it("counts only distinct earlier smart-money buyers and signed SOL flow", () => {
    const at = new Date("2026-12-22T10:00:00Z");
    const swaps = [
      { walletAddress: WALLET, blockTime: new Date(at.getTime() - 120_000), side: "buy", quoteAsset: "SOL", quoteAmount: 2 },
      { walletAddress: WALLET, blockTime: new Date(at.getTime() - 60_000), side: "buy", quoteAsset: "SOL", quoteAmount: 1 },
      { walletAddress: "another", blockTime: new Date(at.getTime() - 300_000), side: "sell", quoteAsset: "SOL", quoteAmount: 0.5 },
      { walletAddress: "future", blockTime: new Date(at.getTime() + 1000), side: "buy", quoteAsset: "SOL", quoteAmount: 100 },
      { walletAddress: "late-ingested", blockTime: new Date(at.getTime() - 1000),
        createdAt: new Date(at.getTime() + 1000), side: "buy", quoteAsset: "SOL", quoteAmount: 100 },
    ];
    expect(calculateSmartMoneyConfluence(swaps, at)).toEqual({
      walletsInMint5m: 1, walletsInMint1h: 1, netSol1h: 2.5,
    });
  });

  it("computes strictly prior caller stats with zero lookahead leakage and joins taken vs skipped outcomes", () => {
    const t1 = new Date("2026-12-20T10:00:00Z");
    const t2 = new Date("2026-12-22T10:00:00Z");
    const baseCall = {
      callerId: 7,
      callerUsername: "mossy",
      mint: TOKEN_A,
      symbol: "PINCH",
      name: "Pocket Lobster",
      guildId: "g1",
      channelId: "c1",
      messageId: null,
      entryPriceUsd: 0.001,
      entryMarketCapUsd: 100_000,
      currentPriceUsd: 0.002,
      currentMarketCapUsd: 200_000,
      athPriceUsd: 0.003,
      athMarketCapUsd: 300_000,
      currentMultiplier: 2,
      athMultiplier: 3,
      netReturnPct: 100,
      isFirstCall: true,
      triggeredVaultBuy: false,
      lastUpdatedAt: t2,
    };

    // The mutable call row eventually reached 100x, but only 3x had been
    // captured when call 2 was made.
    const call1 = { ...baseCall, id: 10, calledAt: t1, athMultiplier: 100.0 };
    const call2 = { ...baseCall, id: 11, calledAt: t2, athMultiplier: 1.1 };

    const dataset: Parameters<typeof buildRlDecisionDataset>[0] = {
      calls: [call1, call2],
      allCallsForHistory: [call1, call2,
        { ...call1, id: 12, guildId: "another-guild", calledAt: new Date(t1.getTime() - 60_000) }],
      scans: [
        {
          id: 1,
          mint: TOKEN_A,
          symbol: "PINCH",
          name: "Pocket Lobster",
          pairAddress: "p1",
          dexId: "raydium",
          priceUsd: 0.001,
          marketCapUsd: 100_000,
          fdvUsd: 100_000,
          liquidityUsd: 25_000,
          volume5mUsd: 5_000,
          volume1hUsd: 20_000,
          volume6hUsd: 50_000,
          volume24hUsd: 100_000,
          priceChange5m: 12,
          priceChange1h: 40,
          priceChange6h: 80,
          priceChange24h: 120,
          buys24h: 300,
          sells24h: 100,
          top10HolderPct: 18,
          riskScore: 15,
          riskLevel: "low",
          riskFlags: ["fresh_wallets"],
          mintAuthorityRevoked: true,
          freezeAuthorityRevoked: true,
          lpBurnedPct: 100,
          isPumpFun: true,
          pairCreatedAt: new Date(t1.getTime() - 3600_000),
          rawSnapshot: {
            _botContext: { entryCallId: 10 },
            webacy: { holders: 420, snipersPct: 3.5 },
            solanaTrackerMetrics: { devPercentage: 1.2, bundlers: { percentage: 2.5 } },
          },
          guildId: "g1",
          scannedByDiscordId: "u1",
          channelId: "c1",
          scannedAt: t1,
        },
      ],
      theses: [{
        id: 1, callId: 11, guildId: "g1", channelId: "c1",
        parentMessageId: "m1", mint: TOKEN_A, symbol: "PINCH",
        name: "Pocket Lobster", submitterDiscordId: "u1",
        submitterUsername: "mossy", submitterDisplayName: "mossy",
        thesis: "A catalyst learned only after the call", publicMessageId: null,
        createdAt: new Date(t2.getTime() + 1000),
        updatedAt: new Date(t2.getTime() + 1000),
      }],
      certificationEvents: [{
        id: 1, callerId: 7, guildId: "g1", previousStatus: "eligible",
        newStatus: "certified", actor: "system", reason: null,
        metricsSnapshot: null, createdAt: new Date(t1.getTime() + 1000),
      }],
      peakObservations: [{
        id: 1, callId: 10, observedAt: new Date(t2.getTime() + 1000),
        priceUsd: 0.1, marketCapUsd: 10_000_000, athMultiplier: 100,
      }],
      snapshots: [
        {
          id: 1,
          callId: 10,
          mint: TOKEN_A,
          horizon: "1h",
          targetAt: new Date(t1.getTime() + 3600_000),
          capturedAt: new Date(t1.getTime() + 3610_000),
          captureLagSec: 10,
          priceUsd: 0.0024,
          marketCapUsd: 240_000,
          liquidityUsd: 40_000,
          volume5mUsd: 10_000,
          volume1hUsd: 80_000,
          returnMultiple: 2.4,
          returnPct: 140,
          athMultipleSoFar: 3.0,
          pairDead: false,
        },
        {
          id: 3,
          callId: 10,
          mint: TOKEN_A,
          horizon: "24h",
          targetAt: new Date(t1.getTime() + 86400_000),
          capturedAt: new Date(t2.getTime() + 1000),
          captureLagSec: 86401,
          priceUsd: 0.1,
          marketCapUsd: 10_000_000,
          liquidityUsd: 40_000,
          volume5mUsd: 10_000,
          volume1hUsd: 80_000,
          returnMultiple: 100,
          returnPct: 9900,
          athMultipleSoFar: 100,
          pairDead: false,
        },
        {
          id: 2,
          callId: 11,
          mint: TOKEN_A,
          horizon: "24h",
          targetAt: new Date(t2.getTime() + 86400_000),
          capturedAt: new Date(t2.getTime() + 86410_000),
          captureLagSec: 10,
          priceUsd: null,
          marketCapUsd: 0,
          liquidityUsd: 0,
          volume5mUsd: 0,
          volume1hUsd: 0,
          returnMultiple: 0,
          returnPct: -100,
          athMultipleSoFar: 1.1,
          pairDead: true,
        },
      ],
      positions: [
        {
          walletAddress: WALLET,
          mint: TOKEN_A,
          status: "closed",
          matchedCallId: 10,
          matchedScanId: 1,
          firstBuyAt: new Date(t1.getTime() + 15_000),
          lastTradeAt: new Date(t1.getTime() + 900_000),
          closedAt: new Date(t1.getTime() + 900_000),
          holdDurationSec: 885,
          entryLatencySec: 15,
          slippageVsCallPct: 2.0,
          numBuys: 1,
          numSells: 1,
          tokensBought: 1000,
          tokensSold: 1000,
          remainingTokens: 0,
          totalBuyQuoteUsd: 200,
          totalSellQuoteUsd: 450,
          totalBuySol: 1,
          totalSellSol: 2.25,
          totalFeeLamports: 200_000,
          avgEntryPriceUsd: 0.00102,
          avgExitPriceUsd: 0.002295,
          realizedPnlUsd: 250,
          realizedPnlSol: 1.25,
          realizedRoiPct: 125,
          realizedMultiple: 2.25,
          dexPrograms: ["pump.fun"],
        },
      ],
    };
    const rows = buildRlDecisionDataset(dataset);
    const reviewed = buildRlDecisionDataset({ ...dataset, scans: dataset.scans.map(scan => ({
      ...scan, rawSnapshot: { ...scan.rawSnapshot, _outcomeReview: { callId: 10, reason: "retired_pool" } },
    })) });
    expect(reviewed[0]).toMatchObject({
      entry_price_usd: null, ret_1h_mult: null, ret_24h_mult: null, ath_multiplier: null,
      hit_1_5x: null, exit_efficiency: null, realized_multiple: 2.25,
    });
    expect(reviewed[1]!.caller_prior_calls).toBe(0);
    expect(rows).toHaveLength(2);

    // Call 1 (taken): zero prior calls -> null hit rate (never leaked from Call 1 or Call 2)
    expect(rows[0]!.call_id).toBe(10);
    expect(rows[0]!.caller_prior_calls).toBe(0);
    expect(rows[0]!.caller_certified_at_call).toBe(0);
    expect(rows[0]!.caller_prior_hit_rate).toBeNull();
    expect(rows[0]!.action_taken).toBe(1);
    expect(rows[0]!.position_status).toBe("closed");
    expect(rows[0]!.realized_multiple).toBeCloseTo(2.25, 4);
    expect(rows[0]!.exit_efficiency).toBeCloseTo(0.0225, 4); // Reward uses eventual 100x ATH
    expect(rows[0]!.ath_observed_at).toBe(new Date(t2.getTime() + 1000).toISOString());
    expect(rows[0]!.ret_1h_mult).toBe(2.4);
    expect(rows[0]!.holder_count).toBe(420);
    const position = { matchedCallId: 10, walletAddress: WALLET, status: "closed" as const,
      firstBuyAt: t1, realizedPnlSol: 0.5, realizedMultiple: 1.5, totalFeeLamports: 1_000_000,
      entryLatencySec: 10, slippageVsCallPct: 1 };
    const digest = summarizeTradingDay(rows, new Set([WALLET]), new Set([WSOL]), [
      position, { ...position, walletAddress: WSOL, realizedPnlSol: -0.25 },
      { ...position, firstBuyAt: t2, realizedPnlSol: 100 },
    ]);
    expect(digest.taken).toBe(1);
    expect(digest.groups.manual.realizedPnlSol).toBeCloseTo(0.499);
    expect(digest.groups.bot.realizedPnlSol).toBeCloseTo(-0.251);
    expect(digest.missed).toEqual([]);
    expect(digest.certified.settled).toBe(0);
    expect(rows[0]!.dev_holds_pct).toBe(1.2);
    expect(rows[0]!.bundler_pct).toBe(2.5);
    expect(rows[1]!.ath_24h_multiplier).toBeNull();
    expect(rows[1]!.outcome_24h_captured_at).toBeNull();
    expect(rows[0]!.sniper_pct).toBe(3.5);

    // Call 2 (skipped): prior stats reflect ONLY Call 1 (1/1 hit, avg ATH 3.0)
    expect(rows[1]!.call_id).toBe(11);
    expect(rows[1]!.caller_prior_calls).toBe(1);
    expect(rows[1]!.caller_certified_at_call).toBe(1);
    expect(rows[1]!.caller_prior_hit_rate).toBe(1);
    expect(rows[1]!.caller_prior_avg_ath).toBe(3.0);
    expect(rows[1]!.has_thesis).toBe(0);
    expect(rows[1]!.action_taken).toBe(0);
    expect(rows[1]!.position_status).toBe("skipped");
    expect(rows[1]!.pair_dead_24h).toBeNull();
    expect(rows[1]!.ret_24h_mult).toBeNull();
    expect(rows[1]).toMatchObject({ hit_1_5x: null, hit_2x: null, hit_3x: null });
    expect(rows[0]).toMatchObject({ hit_1_5x: 1, hit_2x: 1, hit_3x: 1 });

    // Verify JSONL & CSV serialization
    const jsonlLines = serializeDatasetToJsonl(rows).trim().split("\n");
    expect(jsonlLines).toHaveLength(2);
    expect(JSON.parse(jsonlLines[0]!).call_id).toBe(10);

    const csvLines = serializeDatasetToCsv(rows).trim().split("\n");
    expect(csvLines).toHaveLength(3);
    expect(csvLines[0]).toContain("action_taken");
    expect(csvLines[0]).toContain("caller_prior_hit_rate");
  });
});
