import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPrivateTraderSignal, calculatePriorCallerStats } from "../services/privateTraderSignal";
import { scanSolanaTokenLive } from "../services/solanaScanner";
import {
  fetchWebacyScanMetrics,
  mapWebacyTradingLiteToMetrics,
  resetWebacyCacheForTests,
  type WebacyTradingLiteResponse,
} from "../services/webacyMetrics";

vi.mock("@workspace/db", () => ({ db: {} }));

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

describe("Webacy bot-scan details", () => {
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const lite = {
    TotalHolders: 320, Top10Holders: 12, SniperPercentageHolding: 1,
    BundlerPercentageHolding: 2, DevHoldingPercentage: 3, mintable: false, freezable: false,
  };
  const holders = {
    token_address: mint, total_holders_count: 321,
    first_buyers_analysis: {
      unique_buyers_count: 50, buyers_still_holding_count: 9, current_holding_percentage: 25.09,
      bundled_current_holding_percentage: 91, snipers_current_holding_percentage: 82,
      dev_holdings_percentage: 76, wallets: ["do not publish"],
    },
    top_10_holders_analysis: { percentageHeldByTop10: 99 },
  };
  const history = {
    risk: { overallRisk: 14.14213562373095 },
    metadata: { chain: "sol", contract_address: mint },
    metrics: { current_price: 99999 },
  };
  const fields = { webacyRisk: history.risk.overallRisk, earlyBuyers: 50, earlyHoldingPct: 25.09, earlyRetention: 9 };
  const missing = { webacyRisk: null, earlyBuyers: null, earlyHoldingPct: null, earlyRetention: null };

  afterEach(() => {
    vi.useRealTimers();
    resetWebacyCacheForTests();
  });

  it("opts in explicitly, shares pending requests and independently expires the lite cache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-07T00:01:00Z"));
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const path = new URL(String(input)).pathname;
      return Response.json(path.startsWith("/tokens/") ? history : path.startsWith("/holder-analysis/") ? holders : lite);
    });
    const scan = (enabled = false) => fetchWebacyScanMetrics(mint, "fixture", fetchImpl, enabled);
    await fetchWebacyScanMetrics(mint, "", fetchImpl, true);
    expect(fetchImpl).not.toHaveBeenCalled();
    const quick = scan();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const full = Promise.all([scan(true), scan(true)]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect((await quick).metrics?.webacyRisk).toBeUndefined();
    expect((await full)[0]?.metrics).toMatchObject(fields);
    const root = "https://api.webacy.com";
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      root + "/trading-lite/" + mint + "?chain=sol",
      root + "/holder-analysis/" + mint + "?chain=sol",
      root + "/tokens/" + mint + "?chain=sol&metrics-date=07-03-2026",
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("x-api-key")).toBe("fixture");
    }
    vi.advanceTimersByTime(60_001);
    await scan(true);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(240_000);
    await scan(true);
    expect(fetchImpl).toHaveBeenCalledTimes(7);
  });

  it("preserves decision inputs and limits private history to scalar values", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fetchImpl: typeof fetch = async input => {
      const url = new URL(String(input));
      if (url.host === "api.webacy.com") {
        return Response.json(url.pathname.startsWith("/tokens/") ? history :
          url.pathname.startsWith("/holder-analysis/") ? holders : lite);
      }
      if (url.host === "api.dexscreener.com") return Response.json({ pairs: [{
        chainId: "solana", baseToken: { address: mint, symbol: "TEST", name: "Test" },
        priceUsd: "0.01", marketCap: 100_000, liquidity: { usd: 50_000 },
      }] });
      if (url.host === "api.rugcheck.xyz") return Response.json({ score_normalised: 4, risks: [] });
      return Response.json({ result: { value: null } });
    };
    const options = { fetchImpl, webacyApiKey: "fixture", rpcUrl: "http://localhost:8899" };
    const base = await scanSolanaTokenLive(mint, options);
    const scan = await scanSolanaTokenLive(mint, { ...options, includeWebacyDetails: true });
    expect(scan).toEqual({ ...base, solanaTrackerMetrics: { ...base.solanaTrackerMetrics, ...fields } });
    expect(scan.solanaTrackerMetrics?.freshWallets.count).toBeNull();
    expect(scan.solanaTrackerMetrics?.insiders.count).toBeNull();
    const calledAt = new Date();
    type Input = Parameters<typeof buildPrivateTraderSignal>[0];
    const payload = buildPrivateTraderSignal({
      scan, thesisText: null,
      call: { id: 1, mint, calledAt, callerId: 4, isFirstCall: true } as Input["call"],
      caller: { certificationStatus: "certified" } as Input["caller"],
      stats: calculatePriorCallerStats({ at: calledAt, history: [], snapshots: [], multiCallerCount1h: 0 }),
    });
    expect(payload.scan.webacy).toEqual({ bundlerPct: 2, sniperPct: 1, devPct: 3, holderCount: 320, ...fields });
  });

  it("bounds slow optional requests without discarding the other source", async () => {
    vi.useFakeTimers();
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/tokens/")) {
        return new Promise<Response>((_, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
        });
      }
      return Response.json(path.startsWith("/holder-analysis/") ? holders : lite);
    };
    const result = fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await result).toMatchObject({ error: null, metrics: { ...fields, webacyRisk: null, devPercentage: 3 } });
  });

  it.each(["provider_unavailable", "unsupported_token_age", "unknown"])(
    "keeps unavailable %s and unanalyzed risk separate from observed zero", async data_availability => {
      const fetchImpl: typeof fetch = async input => {
        const path = new URL(String(input)).pathname;
        return Response.json(path.startsWith("/tokens/") ? { risk: { overallRisk: 0, analyzed: false } } :
          path.startsWith("/holder-analysis/") ? { ...holders, data_availability } : lite);
      };
      expect((await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true)).metrics).toMatchObject(missing);
    },
  );

  it("retains confirmed zero values even if trading-lite is unavailable", async () => {
    const fetchImpl: typeof fetch = async input => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/trading-lite/")) return new Response(null, { status: 429 });
      return Response.json(path.startsWith("/tokens/") ? { risk: { overallRisk: 0, analyzed: true } } :
        { first_buyers_analysis: { unique_buyers_count: 0, buyers_still_holding_count: 0, current_holding_percentage: 0 } });
    };
    const result = await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true);
    expect(result).toMatchObject({
      error: "HTTP 429", mintable: null, freezable: null, top10HolderPct: null,
      metrics: { webacyRisk: 0, earlyBuyers: 0, earlyHoldingPct: 0, earlyRetention: 0, devPercentage: null },
    });
  });

  it("ignores mismatched token addresses and malformed optional payloads", async () => {
    for (const [holderBody, historyBody] of [
      [{ ...holders, token_address: "other" }, { ...history, metadata: { contract_address: "other" } }],
      [{ first_buyers_analysis: { unique_buyers_count: -1, current_holding_percentage: 101,
        buyers_still_holding_count: 1.5 } }, { risk: { overallRisk: "0" } }],
    ]) {
      const fetchImpl: typeof fetch = async input => {
        const path = new URL(String(input)).pathname;
        return Response.json(path.startsWith("/tokens/") ? historyBody :
          path.startsWith("/holder-analysis/") ? holderBody : lite);
      };
      expect((await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true)).metrics).toMatchObject(missing);
    }
  });
});
