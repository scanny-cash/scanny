import { recordOperationSignal } from "./operationsHealth";

export interface PnlChartCandle {
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface PnlMarketCapChart {
  candles: PnlChartCandle[];
  startTimeSec: number;
  endTimeSec: number;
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

export const PNL_CANDLE_COUNT = 45;
const MAX_PEAK_HISTORY_CANDLES = 500;
const CHART_CACHE_TTL_MS = 60_000;
const CHART_CACHE_MAX_ENTRIES = 200;
const CHART_INTERVALS = [
  { type: "1s", seconds: 1 },
  { type: "5s", seconds: 5 },
  { type: "15s", seconds: 15 },
  { type: "30s", seconds: 30 },
  { type: "1m", seconds: 60 },
  { type: "3m", seconds: 180 },
  { type: "5m", seconds: 300 },
  { type: "15m", seconds: 900 },
  { type: "30m", seconds: 1_800 },
  { type: "1h", seconds: 3_600 },
  { type: "2h", seconds: 7_200 },
  { type: "3h", seconds: 10_800 },
  { type: "4h", seconds: 14_400 },
  { type: "5h", seconds: 18_000 },
  { type: "6h", seconds: 21_600 },
  { type: "8h", seconds: 28_800 },
  { type: "12h", seconds: 43_200 },
  { type: "1d", seconds: 86_400 },
  { type: "3d", seconds: 259_200 },
  { type: "1w", seconds: 604_800 },
  { type: "1mn", seconds: 2_592_000 },
] as const;

export interface BondingCurvePoolInfo {
  poolId: string;
  createdAt: string | null;
  migratedAt: string | null;
}

function parseSolanaTrackerCandles(
  payload: SolanaTrackerChartResponse,
): PnlChartCandle[] {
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
    .sort((a, b) => a.timeSec - b.timeSec);
}

async function fetchSolanaTrackerChartCandles(
  url: string,
  apiKey: string,
  providerErrorsAreFatal = false,
): Promise<PnlChartCandle[]> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "x-api-key": apiKey,
      },
      redirect: "error",
      signal: AbortSignal.timeout(4500),
    });
    if (!response.ok) {
      recordOperationSignal("chartData", false, "Chart provider request failed.");
      if (providerErrorsAreFatal) {
        throw new Error(`Market-cap history provider returned HTTP ${response.status}.`);
      }
      return [];
    }
    const payload = (await response.json()) as SolanaTrackerChartResponse;
    const candles = parseSolanaTrackerCandles(payload);
    recordOperationSignal(
      "chartData",
      candles.length > 0,
      candles.length > 0 ? null : "Chart provider returned no usable data.",
    );
    return candles;
  } catch (error) {
    recordOperationSignal("chartData", false, "Chart provider request failed.");
    if (providerErrorsAreFatal) {
      throw error instanceof Error
        ? error
        : new Error("Market-cap history provider request failed.");
    }
    return [];
  }
}

export function mergePreAndPostMigrationCandles(
  curveCandles: PnlChartCandle[],
  mainCandles: PnlChartCandle[],
  migratedAtSec: number,
  mainIntervalSec: number,
): PnlChartCandle[] {
  if (curveCandles.length === 0) return mainCandles;
  const preMigration = curveCandles.filter(
    (candle) => candle.timeSec <= migratedAtSec,
  );
  const effectiveCurve = preMigration.length > 0 ? preMigration : curveCandles;
  const postMigration: PnlChartCandle[] = [];
  for (const candle of mainCandles) {
    if (candle.timeSec + mainIntervalSec <= migratedAtSec) {
      continue;
    }
    if (candle.timeSec < migratedAtSec) {
      postMigration.push({ ...candle, timeSec: migratedAtSec });
    } else {
      postMigration.push(candle);
    }
  }
  return [...effectiveCurve, ...postMigration].sort(
    (a, b) => a.timeSec - b.timeSec,
  );
}

export function getPeakMarketCapWithinInterval(
  candles: PnlChartCandle[],
  startTimeSec: number,
  endTimeSec: number,
): number | null {
  let peak: number | null = null;
  for (const candle of candles) {
    if (
      candle.timeSec < startTimeSec ||
      candle.timeSec > endTimeSec ||
      !Number.isFinite(candle.high) ||
      candle.high <= 0
    ) {
      continue;
    }
    peak = peak === null ? candle.high : Math.max(peak, candle.high);
  }
  return peak;
}

const chartCache = new Map<
  string,
  { expiresAt: number; request: Promise<PnlMarketCapChart | null> }
>();

export function getPnlMarketCapCandles(
  mint: string,
  trackingStartAt: string | null,
  bondingCurvePool?: BondingCurvePoolInfo | null,
  providerErrorsAreFatal = false,
): Promise<PnlMarketCapChart | null> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
    return Promise.resolve(null);
  }
  const apiKey = process.env["SOLANA_TRACKER_API_KEY"]?.trim();
  const trackingStartAtMs = trackingStartAt
    ? Date.parse(trackingStartAt)
    : Number.NaN;
  if (!apiKey || !Number.isFinite(trackingStartAtMs)) {
    if (providerErrorsAreFatal) {
      return Promise.reject(
        new Error(
          !apiKey
            ? "Market-cap history provider is not configured."
            : "Call entry time is invalid.",
        ),
      );
    }
    return Promise.resolve(null);
  }

  const timeTo = Math.floor(Date.now() / 1000);
  const timeFrom = Math.floor(trackingStartAtMs / 1000);
  if (timeFrom >= timeTo) {
    if (providerErrorsAreFatal) {
      return Promise.reject(new Error("Call entry time is not before the current time."));
    }
    return Promise.resolve(null);
  }
  const cacheKey = [
    mint,
    timeFrom,
    timeTo,
    bondingCurvePool?.poolId ?? "",
    bondingCurvePool?.migratedAt ?? "",
    providerErrorsAreFatal ? "strict" : "fallback",
  ].join(":");
  const cached = chartCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.request;

  const targetIntervalSeconds =
    (timeTo - timeFrom) / MAX_PEAK_HISTORY_CANDLES;
  const interval =
    CHART_INTERVALS.find(
      (candidate) => candidate.seconds >= targetIntervalSeconds,
    ) ?? CHART_INTERVALS[CHART_INTERVALS.length - 1]!;
  const mainQuery = new URLSearchParams({
    type: interval.type,
    time_from: String(Math.max(0, timeFrom)),
    time_to: String(timeTo),
    marketCap: "true",
    currency: "usd",
    removeOutliers: "false",
    dynamicPools: "true",
    timezone: "UTC",
  });
  const mainUrl = `https://data.solanatracker.io/chart/${encodeURIComponent(mint)}?${mainQuery}`;

  let curveRequest: Promise<PnlChartCandle[]> = Promise.resolve([]);
  let migratedAtSec: number | null = null;
  if (
    bondingCurvePool?.poolId &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(bondingCurvePool.poolId) &&
    bondingCurvePool.migratedAt
  ) {
    const migratedMs = Date.parse(bondingCurvePool.migratedAt);
    const parsedPoolCreatedAtMs = bondingCurvePool.createdAt
      ? Date.parse(bondingCurvePool.createdAt)
      : Number.NaN;
    const poolCreatedAtMs = Number.isFinite(parsedPoolCreatedAtMs)
      ? parsedPoolCreatedAtMs
      : trackingStartAtMs;
    const curveStartMs = Math.max(poolCreatedAtMs, trackingStartAtMs);
    if (Number.isFinite(migratedMs)) {
      migratedAtSec = Math.floor(migratedMs / 1000);
      if (Number.isFinite(curveStartMs)) {
        const curveStartSec = Math.floor(curveStartMs / 1000);
        const curveDuration = migratedAtSec - curveStartSec;
        if (curveDuration > 0) {
          const curveTargetSeconds = Math.max(
            1,
            Math.min(interval.seconds, curveDuration / 4),
          );
          const curveInterval =
            [...CHART_INTERVALS]
              .reverse()
              .find((candidate) => candidate.seconds <= curveTargetSeconds) ??
            CHART_INTERVALS[0];
          const curveQuery = new URLSearchParams({
            type: curveInterval.type,
            time_from: String(Math.max(0, curveStartSec)),
            time_to: String(migratedAtSec + curveInterval.seconds),
            marketCap: "true",
            currency: "usd",
            removeOutliers: "false",
            timezone: "UTC",
          });
          const curveUrl = `https://data.solanatracker.io/chart/${encodeURIComponent(mint)}/${encodeURIComponent(bondingCurvePool.poolId)}?${curveQuery}`;
          curveRequest = fetchSolanaTrackerChartCandles(
            curveUrl,
            apiKey,
            providerErrorsAreFatal,
          );
        }
      }
    }
  }

  const request = Promise.all([
    fetchSolanaTrackerChartCandles(
      mainUrl,
      apiKey,
      providerErrorsAreFatal,
    ),
    curveRequest,
  ]).then(([mainCandles, curveCandles]) => {
    const candles =
      migratedAtSec !== null && curveCandles.length > 0
        ? mergePreAndPostMigrationCandles(
            curveCandles,
            mainCandles,
            migratedAtSec,
            interval.seconds,
          )
        : mainCandles;
    if (candles.length === 0) return null;
    const firstSourceCandleTime = candles[0]!.timeSec;
    const startTimeSec = Math.max(
      timeFrom - interval.seconds,
      Math.min(timeFrom, firstSourceCandleTime),
    );
    return { candles, startTimeSec, endTimeSec: timeTo };
  });

  chartCache.set(cacheKey, {
    expiresAt: Date.now() + CHART_CACHE_TTL_MS,
    request,
  });
  if (providerErrorsAreFatal) {
    void request.catch(() => {
      if (chartCache.get(cacheKey)?.request === request) {
        chartCache.delete(cacheKey);
      }
    });
  }
  if (chartCache.size > CHART_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [cachedKey, entry] of chartCache) {
      if (entry.expiresAt <= now) chartCache.delete(cachedKey);
    }
    while (chartCache.size > CHART_CACHE_MAX_ENTRIES) {
      const oldestKey = chartCache.keys().next().value;
      if (oldestKey === undefined) break;
      chartCache.delete(oldestKey);
    }
  }
  return request;
}
