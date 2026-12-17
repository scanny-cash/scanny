import { describe, it, expect } from "vitest";
import {
  buildPhanesRickEmbed,
  extractSolanaAddresses,
  isValidSolanaAddress,
  scanSolanaTokenLive,
} from "../services/solanaScanner";
import {
  buildLeaderboard,
  evaluateCallerCertification,
} from "../services/certificationEngine";
import {
  computeEqualThirdFeeSplit,
  computeSimulatedCloseAndPayout,
  computeSimulatedEntry,
  LAMPORTS_PER_SOL,
} from "../services/treasuryVaultEngine";
import type { Call, Caller } from "@workspace/db/schema";

describe("M1: Live Solana Scanner & Phanes/Rick Discord Formatting", () => {
  it("validates and extracts Solana base58 mint addresses from Discord chat messages", () => {
    const bonkMint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    expect(isValidSolanaAddress(bonkMint)).toBe(true);
    expect(isValidSolanaAddress("not-a-solana-mint!")).toBe(false);

    const extracted = extractSolanaAddresses(
      `yo check this out ${bonkMint} looks early!`,
    );
    expect(extracted).toEqual([bonkMint]);
  });

  it("resolves live Solana token analytics and builds a Phanes/Rick Discord embed", async () => {
    const bonkMint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const scan = await scanSolanaTokenLive(bonkMint);

    expect(scan.mint).toBe(bonkMint);
    expect(scan.symbol.toUpperCase()).toContain("BONK");
    expect(scan.priceUsd).toBeGreaterThan(0);
    expect(scan.marketCapUsd).toBeGreaterThan(0);
    expect(scan.liquidityUsd).toBeGreaterThan(0);
    expect(scan.dataSources).toContain("dexscreener");
    expect(["low", "medium", "high", "critical"]).toContain(scan.riskLevel);
    expect(Array.isArray(scan.riskFlags)).toBe(true);

    const embed = buildPhanesRickEmbed(scan, {
      firstCallerName: "SolSniper",
      firstCallMcUsd: scan.marketCapUsd / 2,
      athMultiplier: 2.0,
      callerCertified: true,
      vaultBuyTriggered: true,
    });

    expect(embed.title).toBe("");
    expect(embed.fields).toHaveLength(0);
    expect(embed.description).toContain("FDV:");
    expect(embed.description).toContain("Age:");
    expect(embed.description).toContain("First:");
    expect(embed.description).toContain("Chart:");
    expect(embed.description).toContain("More:");

    const enrichedEmbed = buildPhanesRickEmbed({
      ...scan,
      isPumpFun: true,
      solanaTrackerMetrics: {
        pumpCurvePct: 91,
        holderCount: 201,
        topHolderPercentages: [3.2, 3, 2.6, 2.5, 2.4],
        averageTopHolderAgeWeeks: 24,
        snipers: { count: 4, percentage: 0.0308 },
        bundlers: {
          count: 3,
          percentage: 2.1,
          initialPercentage: 4.3,
        },
        insiders: { count: 2, percentage: 1.2 },
        freshWallets: {
          count: 5,
          percentage: 4,
          initialPercentage: 14,
        },
        devPercentage: 0,
      },
      analyticsWarning: null,
    });
    expect(enrichedEmbed.description).toContain("91%** @ Pump");
    expect(enrichedEmbed.description).toContain("TH: **3.2**");
    expect(enrichedEmbed.description).toContain("Total: **201**");
    expect(enrichedEmbed.description).toContain("avg **24w** top-wallet age");
    expect(enrichedEmbed.description).toContain("Bundlers: 3");
    expect(enrichedEmbed.description).toContain("Snipers: 4 · **0.031%**");
    expect(enrichedEmbed.description).toContain("Fresh: 5");
    expect(enrichedEmbed.description).toContain("DEV: **0%**");
    expect(enrichedEmbed.description).toContain("\n\n👥 TH:");
    expect(enrichedEmbed.description).toContain("\n\n📦 Bundlers:");
    expect(enrichedEmbed.description).toContain("\n\n📈 Chart:");
    expect(enrichedEmbed.description).toContain("\n\n```");
  }, 15_000);
});

describe("M2: Caller Certification Gate & Leaderboards", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const hourMs = 60 * 60 * 1000;
  const dayMs = 24 * hourMs;

  function makeCalls(
    count: number,
    opts: { ageHours?: number; winCount: number; winRet?: number; lossRet?: number },
  ) {
    const ageHours = opts.ageHours ?? 48;
    const winRet = opts.winRet ?? 45;
    const lossRet = opts.lossRet ?? -20;
    return Array.from({ length: count }, (_, idx) => {
      const isWin = idx < opts.winCount;
      const ret = isWin ? winRet : lossRet;
      const mult = Number((1 + ret / 100).toFixed(2));
      return {
        calledAt: new Date(now.getTime() - ageHours * hourMs),
        netReturnPct: ret,
        currentMultiplier: mult,
        athMultiplier: isWin ? Number((mult + 0.5).toFixed(2)) : 1.05,
      };
    });
  }

  it("passes when caller has >=30 calls aged >=24h in 30d, >=60% hit rate, and >0% aggregate return", () => {
    const calls = makeCalls(30, { ageHours: 48, winCount: 18, winRet: 40, lossRet: -20 });
    const res = evaluateCallerCertification(calls, now);
    expect(res.qualifyingCallsCount).toBe(30);
    expect(res.hitRatePct).toBe(60);
    expect(res.aggregateReturnPct).toBeGreaterThan(0);
    expect(res.meetsAllAutomatedCriteria).toBe(true);
    expect(res.failureReasons).toHaveLength(0);
  });

  it("rejects calls younger than 24 hours from qualifying count", () => {
    const calls = makeCalls(35, { ageHours: 12, winCount: 30 });
    const res = evaluateCallerCertification(calls, now);
    expect(res.totalCallsInWindow).toBe(35);
    expect(res.qualifyingCallsCount).toBe(0);
    expect(res.pendingAgeCallsCount).toBe(35);
    expect(res.meetsCallCount).toBe(false);
    expect(res.meetsAllAutomatedCriteria).toBe(false);
  });

  it("rejects calls older than the 30-day rolling window", () => {
    const calls = makeCalls(35, { ageHours: 35 * 24, winCount: 30 });
    const res = evaluateCallerCertification(calls, now);
    expect(res.qualifyingCallsCount).toBe(0);
    expect(res.meetsAllAutomatedCriteria).toBe(false);
  });

  it("rejects callers below 60% hit rate or with non-positive aggregate return", () => {
    // 56.67% hit rate -> fails hit rate
    const lowHit = evaluateCallerCertification(
      makeCalls(30, { ageHours: 48, winCount: 17, winRet: 100, lossRet: -10 }),
      now,
    );
    expect(lowHit.meetsHitRate).toBe(false);
    expect(lowHit.meetsAllAutomatedCriteria).toBe(false);

    // 70% hit rate (21 wins of +5%, 9 losses of -40% -> aggregate = 105 - 360 = -255%) -> fails aggregate return
    const negAgg = evaluateCallerCertification(
      makeCalls(30, { ageHours: 48, winCount: 21, winRet: 5, lossRet: -40 }),
      now,
    );
    expect(negAgg.meetsHitRate).toBe(true);
    expect(negAgg.meetsAggregateReturn).toBe(false);
    expect(negAgg.meetsAllAutomatedCriteria).toBe(false);
  });

  it("ranks callers accurately on the leaderboard", () => {
    const makeCaller = (id: number, username: string, status: string): Caller => ({
      id,
      discordUserId: String(id),
      username,
      displayName: username,
      avatarUrl: null,
      guildId: "g1",
      payoutWallet: null,
      certificationStatus: status,
      certifiedAt: null,
      certifiedBy: null,
      certificationNotes: null,
      createdAt: now,
      updatedAt: now,
    });

    const toDbCalls = (callerId: number, inputs: ReturnType<typeof makeCalls>): Call[] =>
      inputs.map((c, idx) => ({
        id: callerId * 100 + idx,
        callerId,
        mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        symbol: "BONK",
        name: "Bonk",
        guildId: "g1",
        channelId: "#alpha",
        messageId: null,
        entryPriceUsd: 0.01,
        entryMarketCapUsd: 100000,
        currentPriceUsd: 0.01 * c.currentMultiplier,
        currentMarketCapUsd: 100000 * c.currentMultiplier,
        athPriceUsd: 0.01 * c.athMultiplier,
        athMarketCapUsd: 100000 * c.athMultiplier,
        currentMultiplier: c.currentMultiplier,
        athMultiplier: c.athMultiplier,
        netReturnPct: c.netReturnPct,
        isFirstCall: true,
        triggeredVaultBuy: false,
        calledAt: new Date(now.getTime() - 3 * dayMs),
        lastUpdatedAt: now,
      }));

    const lb = buildLeaderboard(
      [
        {
          caller: makeCaller(1, "low_hit", "unqualified"),
          calls: toDbCalls(1, makeCalls(10, { winCount: 4 })),
        },
        {
          caller: makeCaller(2, "top_hit", "certified"),
          calls: toDbCalls(2, makeCalls(30, { winCount: 24 })),
        },
      ],
      { timeframe: "30d", sortBy: "hitRate", now },
    );

    expect(lb[0]!.caller.username).toBe("top_hit");
    expect(lb[0]!.rank).toBe(1);
    expect(lb[0]!.hitRatePct).toBe(80);
    expect(lb[1]!.caller.username).toBe("low_hit");
  });
});

describe("M3: Equal-Third Fee Splitter & 25% Realized Net-Profit Payout Accounting", () => {
  it("splits incoming Pump.fun creator fees into exact equal thirds with lamport remainder conservation", () => {
    // Divisible case: 30 SOL -> 10 SOL each, 0 remainder
    const exact = computeEqualThirdFeeSplit(30 * LAMPORTS_PER_SOL, 0);
    expect(exact.perVaultLamports).toBe(10 * LAMPORTS_PER_SOL);
    expect(exact.carryOutRemainderLamports).toBe(0);
    expect(exact.perVaultLamports * 3 + exact.carryOutRemainderLamports).toBe(
      30 * LAMPORTS_PER_SOL,
    );

    // Non-divisible sequence: 3 consecutive 1 SOL splits (1_000_000_000 lamports each)
    const s1 = computeEqualThirdFeeSplit(1 * LAMPORTS_PER_SOL, 0);
    expect(s1.perVaultLamports).toBe(333_333_333);
    expect(s1.carryOutRemainderLamports).toBe(1);

    const s2 = computeEqualThirdFeeSplit(
      1 * LAMPORTS_PER_SOL,
      s1.carryOutRemainderLamports,
    );
    expect(s2.perVaultLamports).toBe(333_333_333);
    expect(s2.carryOutRemainderLamports).toBe(2);

    const s3 = computeEqualThirdFeeSplit(
      1 * LAMPORTS_PER_SOL,
      s2.carryOutRemainderLamports,
    );
    expect(s3.perVaultLamports).toBe(333_333_334);
    expect(s3.carryOutRemainderLamports).toBe(0);

    // Across all 3 splits, each vault got exact 1_000_000_000 lamports (1 SOL), 0 lamports lost!
    expect(s1.perVaultLamports + s2.perVaultLamports + s3.perVaultLamports).toBe(
      1 * LAMPORTS_PER_SOL,
    );
  });

  it("calculates exact 25% caller payout strictly on realized net profit after allocated trading costs", () => {
    const entry = computeSimulatedEntry({
      availableBalanceLamports: 20 * LAMPORTS_PER_SOL,
      allocationPerTradeBps: 500, // 5% = 1 SOL gross
      entryPriceUsd: 0.01,
      solPriceUsd: 180,
      slippageBps: 75,
      dexFeeBps: 25,
      networkFeeLamports: 150_000,
    });

    expect(entry.totalDebitLamports).toBe(1 * LAMPORTS_PER_SOL);
    expect(entry.entryFeeLamports).toBe(10_150_000); // 1% of 1 SOL + 150,000 lamports
    expect(entry.costBasisLamports).toBe(989_850_000);

    // Profitable close at 2x price
    const profitClose = computeSimulatedCloseAndPayout({
      costBasisLamports: entry.costBasisLamports,
      entryFeeLamports: entry.entryFeeLamports,
      tokensAcquired: entry.tokensAcquired,
      exitPriceUsd: 0.02,
      solPriceUsd: 180,
      slippageBps: 75,
      dexFeeBps: 25,
      networkFeeLamports: 150_000,
      callerProfitShareBps: 2500,
    });

    expect(profitClose.realizedNetProfitLamports).toBeGreaterThan(0);
    expect(profitClose.callerPayoutLamports).toBe(
      Math.floor((profitClose.realizedNetProfitLamports * 2500) / 10_000),
    );
    // Exact cash-flow conservation to the single lamport:
    expect(
      profitClose.vaultCreditLamports + profitClose.callerPayoutLamports,
    ).toBe(profitClose.grossProceedsLamports - profitClose.exitFeeLamports);
    expect(
      profitClose.callerPayoutLamports + profitClose.vaultRetainedProfitLamports,
    ).toBe(profitClose.realizedNetProfitLamports);

    // Losing close at 0.5x price -> 0 caller payout
    const lossClose = computeSimulatedCloseAndPayout({
      costBasisLamports: entry.costBasisLamports,
      entryFeeLamports: entry.entryFeeLamports,
      tokensAcquired: entry.tokensAcquired,
      exitPriceUsd: 0.005,
      solPriceUsd: 180,
      slippageBps: 75,
      dexFeeBps: 25,
      networkFeeLamports: 150_000,
      callerProfitShareBps: 2500,
    });
    expect(lossClose.realizedNetProfitLamports).toBeLessThan(0);
    expect(lossClose.callerPayoutLamports).toBe(0);

    // Tiny gross gain (+1%) wiped out by 2% round-trip slippage+DEX+network fees -> realized net profit <= 0 -> 0 caller payout
    const feeWipedClose = computeSimulatedCloseAndPayout({
      costBasisLamports: entry.costBasisLamports,
      entryFeeLamports: entry.entryFeeLamports,
      tokensAcquired: entry.tokensAcquired,
      exitPriceUsd: 0.0101,
      solPriceUsd: 180,
      slippageBps: 75,
      dexFeeBps: 25,
      networkFeeLamports: 150_000,
      callerProfitShareBps: 2500,
    });
    expect(feeWipedClose.realizedNetProfitLamports).toBeLessThanOrEqual(0);
    expect(feeWipedClose.callerPayoutLamports).toBe(0);
  });
});
