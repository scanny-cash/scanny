export interface PnlChartCandle {
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface SolanaTrackerChartResponse {
  oclhv?: Array<{
    time?: number;
    open?: number;
    high?: number;
    low?: number;
    close?: number;
  }>;
}

const CANDLE_COUNT = 32;
const CANDLE_INTERVAL_SECONDS = 60;
const CHART_CACHE_TTL_MS = 60_000;
const CHART_CACHE_MAX_ENTRIES = 200;

const chartCache = new Map<
  string,
  { expiresAt: number; request: Promise<PnlChartCandle[]> }
>();

export function getPnlMarketCapCandles(
  mint: string,
): Promise<PnlChartCandle[]> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
    return Promise.resolve([]);
  }
  const apiKey = process.env["SOLANA_TRACKER_API_KEY"]?.trim();
  if (!apiKey) return Promise.resolve([]);

  const cached = chartCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) return cached.request;

  const timeTo = Math.floor(Date.now() / 1000);
  const timeFrom =
    timeTo - CANDLE_INTERVAL_SECONDS * (CANDLE_COUNT + 2);
  const query = new URLSearchParams({
    type: "1m",
    time_from: String(timeFrom),
    time_to: String(timeTo),
    marketCap: "true",
    currency: "usd",
    removeOutliers: "true",
    dynamicPools: "true",
    timezone: "UTC",
  });
  const url = `https://data.solanatracker.io/chart/${encodeURIComponent(mint)}?${query}`;
  const request = fetch(url, {
    headers: {
      Accept: "application/json",
      "x-api-key": apiKey,
    },
    redirect: "error",
    signal: AbortSignal.timeout(4500),
  })
    .then(async (response) => {
      if (!response.ok) return [];
      const payload =
        (await response.json()) as SolanaTrackerChartResponse;
      if (!Array.isArray(payload.oclhv)) return [];

      return payload.oclhv
        .map((candle) => ({
          timeSec: Number(candle.time),
          open: Number(candle.open),
          high: Number(candle.high),
          low: Number(candle.low),
          close: Number(candle.close),
        }))
        .filter(
          (candle) =>
            Number.isFinite(candle.timeSec) &&
            [candle.open, candle.high, candle.low, candle.close].every(
              (value) => Number.isFinite(value) && value > 0,
            ),
        )
        .sort((a, b) => a.timeSec - b.timeSec)
        .slice(-CANDLE_COUNT);
    })
    .catch(() => []);

  chartCache.set(mint, {
    expiresAt: Date.now() + CHART_CACHE_TTL_MS,
    request,
  });
  if (chartCache.size > CHART_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [cachedMint, entry] of chartCache) {
      if (entry.expiresAt <= now) chartCache.delete(cachedMint);
    }
    while (chartCache.size > CHART_CACHE_MAX_ENTRIES) {
      const oldestMint = chartCache.keys().next().value;
      if (oldestMint === undefined) break;
      chartCache.delete(oldestMint);
    }
  }
  return request;
}
