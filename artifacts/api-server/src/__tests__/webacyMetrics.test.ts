import { describe, expect, it } from "vitest";
import { scanSolanaTokenLive } from "../services/solanaScanner";
import {
  mapWebacyTradingLiteToMetrics,
  type WebacyTradingLiteResponse,
} from "../services/webacyMetrics";

it("keeps authority status unknown when providers supply no proof", async () => {
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const fetchImpl: typeof fetch = async (input) => {
    const host = new URL(String(input)).hostname;
    if (host === "dexscreener.com" || host.endsWith(".dexscreener.com")) return Response.json({ pairs: [{
      chainId: "solana", baseToken: { address: mint, symbol: "TEST", name: "Test" },
      priceUsd: "0.01", marketCap: 100_000, liquidity: { usd: 50_000 },
    }] });
    if (host === "rugcheck.xyz" || host.endsWith(".rugcheck.xyz")) return Response.json({ score_normalised: 4, risks: [] });
    return Response.json({ result: { value: null } });
  };
  const scan = await scanSolanaTokenLive(mint, { fetchImpl, webacyApiKey: "", rpcUrl: "http://localhost:8899" });
  expect(scan.mintAuthorityRevoked).toBeNull();
  expect(scan.freezeAuthorityRevoked).toBeNull();
});

describe("mapWebacyTradingLiteToMetrics", () => {
  it("maps trading-lite fields onto the scan metrics shape", () => {
    const raw: WebacyTradingLiteResponse = {
      CA: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      DA: "DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj",
      Top10Holders: 40.43,
      TotalHolders: 1020498,
      SniperPercentageHolding: 1.5,
      SniperPercentageOnLaunch: 2,
      SniperConfidence: 88,
      SniperAddresses: [
        { address: "a", initiallyAcquiredPercentage: 1, currentHoldingPercentage: 0 },
        { address: "b", initiallyAcquiredPercentage: 1, currentHoldingPercentage: 0.5 },
      ],
      BundlerPercentageHolding: 0.06,
      BundlerPercentageOnLaunch: 3.2,
      BundlerAddresses: [{ address: "x" }, { address: "y" }, { address: "z" }],
      DevHoldingPercentage: 0,
      DevLaunched24Hours: 1,
      DexScreenerPaid: true,
      buy_sell_taxes: {
        has_buy_tax: true,
        has_sell_tax: true,
        has_transfer_tax: false,
        buy_tax_percentage: 3,
        sell_tax_percentage: 3,
        transfer_tax_percentage: 0,
      },
      pool_fees: {
        dex: "raydium",
        trade_fee_percentage: 0.25,
        creator_fee_percentage: 0,
        total_fee_percentage: 0.25,
      },
      total_effective_fee_percentage: 6.25,
      mintable: false,
      freezable: true,
    };

    const mapped = mapWebacyTradingLiteToMetrics(raw);
    expect(mapped.top10HolderPct).toBe(40.43);
    expect(mapped.mintable).toBe(false);
    expect(mapped.freezable).toBe(true);
    expect(mapped.deployerAddress).toBe("DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj");
    expect(mapped.dexScreenerPaid).toBe(true);
    expect(mapped.totalEffectiveFeePct).toBe(6.25);
    expect(mapped.metrics).toEqual({
      pumpCurvePct: null,
      holderCount: 1020498,
      topHolderPercentages: [40.43],
      averageTopHolderAgeWeeks: null,
      snipers: { count: 2, percentage: 1.5 },
      bundlers: { count: 3, percentage: 0.06, initialPercentage: 3.2 },
      insiders: { count: null, percentage: null },
      freshWallets: {
        count: null,
        percentage: null,
        initialPercentage: null,
      },
      devPercentage: 0,
      sniperConfidence: 88,
      dexScreenerPaid: true,
      deployerAddress: "DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj",
      devLaunched24Hours: 1,
      buySellTaxes: {
        hasBuyTax: true,
        hasSellTax: true,
        hasTransferTax: false,
        buyTaxPct: 3,
        sellTaxPct: 3,
        transferTaxPct: 0,
      },
      poolFees: {
        dex: "raydium",
        tradeFeePct: 0.25,
        creatorFeePct: 0,
        totalFeePct: 0.25,
      },
      totalEffectiveFeePct: 6.25,
      sniperAddresses: [
        { address: "a", initiallyAcquiredPct: 1, currentHoldingPct: 0 },
        { address: "b", initiallyAcquiredPct: 1, currentHoldingPct: 0.5 },
      ],
      bundlerAddresses: [
        { address: "x", initiallyAcquiredPct: null, currentHoldingPct: null },
        { address: "y", initiallyAcquiredPct: null, currentHoldingPct: null },
        { address: "z", initiallyAcquiredPct: null, currentHoldingPct: null },
      ],
    });
  });

  it("returns null metrics when the payload has no usable signals", () => {
    expect(mapWebacyTradingLiteToMetrics({})).toEqual({
      metrics: null,
      top10HolderPct: null,
      mintable: null,
      freezable: null,
      deployerAddress: null,
      dexScreenerPaid: null,
      totalEffectiveFeePct: null,
      error: null,
    });
    expect(mapWebacyTradingLiteToMetrics(null).metrics).toBeNull();
  });
});
