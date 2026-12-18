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
    if (!response.ok) return [];
    const payload = (await response.json()) as SolanaTrackerChartResponse;
    return parseSolanaTrackerCandles(payload);
  } catch {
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

const chartCache = new Map<
  string,
  { expiresAt: number; request: Promise<PnlMarketCapChart | null> }
>();

export function getPnlMarketCapCandles(
  mint: string,
  coinStartAt: string | null,
  bondingCurvePool?: BondingCurvePoolInfo | null,
): Promise<PnlMarketCapChart | null> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
    return Promise.resolve(null);
  }
  const apiKey = process.env["SOLANA_TRACKER_API_KEY"]?.trim();
  const coinStartAtMs = coinStartAt ? Date.parse(coinStartAt) : Number.NaN;
  if (!apiKey || !Number.isFinite(coinStartAtMs)) {
    return Promise.resolve(null);
  }

  const cached = chartCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) return cached.request;

  const timeTo = Math.floor(Date.now() / 1000);
  const timeFrom = Math.floor(coinStartAtMs / 1000);
  if (timeFrom >= timeTo) return Promise.resolve(null);
  const targetIntervalSeconds = (timeTo - timeFrom) / PNL_CANDLE_COUNT;
  const interval =
    [...CHART_INTERVALS]
      .reverse()
      .find((candidate) => candidate.seconds <= targetIntervalSeconds) ??
    CHART_INTERVALS[0];
  const mainQuery = new URLSearchParams({
    type: interval.type,
    time_from: String(Math.max(0, timeFrom - interval.seconds)),
    time_to: String(timeTo),
    marketCap: "true",
    currency: "usd",
    removeOutliers: "true",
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
    const curveStartMs = bondingCurvePool.createdAt
      ? Date.parse(bondingCurvePool.createdAt)
      : coinStartAtMs;
    if (Number.isFinite(migratedMs)) {
      migratedAtSec = Math.floor(migratedMs / 1000);
      const curveStartSec = Number.isFinite(curveStartMs)
        ? Math.floor(curveStartMs / 1000)
        : timeFrom;
      const curveDuration = Math.max(1, migratedAtSec - curveStartSec);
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
        time_from: String(Math.max(0, curveStartSec - curveInterval.seconds)),
        time_to: String(migratedAtSec + curveInterval.seconds),
        marketCap: "true",
        currency: "usd",
        removeOutliers: "false",
        timezone: "UTC",
      });
      const curveUrl = `https://data.solanatracker.io/chart/${encodeURIComponent(mint)}/${encodeURIComponent(bondingCurvePool.poolId)}?${curveQuery}`;
      curveRequest = fetchSolanaTrackerChartCandles(curveUrl, apiKey);
    }
  }

  const request = Promise.all([
    fetchSolanaTrackerChartCandles(mainUrl, apiKey),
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
