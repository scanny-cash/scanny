import type { CoinChartPoint } from "./types";

type CoinChartProps = {
  symbol: string;
  points: readonly CoinChartPoint[];
};

export function buildChartPolyline(values: readonly number[]): string {
  const validValues = values.filter(Number.isFinite);
  if (validValues.length === 0) return "";

  let min = validValues[0]!;
  let max = min;
  for (const value of validValues.slice(1)) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const spread = max - min;

  return validValues
    .map((value, index) => {
      const x =
        validValues.length < 2 ? 50 : (index / (validValues.length - 1)) * 100;
      const y = spread === 0 ? 52 : 94 - ((value - min) / spread) * 84;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

function formatTimestamp(value: string): string {
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime())
    ? "Unknown time"
    : timestamp.toLocaleString();
}

function formatMarketCap(value: number): string {
  return `$${value.toLocaleString(undefined, {
    maximumFractionDigits: 2,
  })}`;
}

export default function CoinChart({ symbol, points }: CoinChartProps) {
  const validPoints = points.filter((point) =>
    Number.isFinite(point.marketCapUsd),
  );
  const values = validPoints.map((point) => point.marketCapUsd);
  const polyline = buildChartPolyline(values);
  const latest = validPoints.at(-1);

  return (
    <section
      aria-label={`${symbol} market-cap chart`}
      className="rounded-xl border border-slate-800 bg-slate-900/50 p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-slate-400">
          ${symbol} · {validPoints.length} samples · USD market cap
        </span>
        {latest && (
          <span className="font-mono text-cyan-200">
            {formatMarketCap(latest.marketCapUsd)}
          </span>
        )}
      </div>

      {validPoints.length === 0 ? (
        <div
          role="status"
          className="flex min-h-48 items-center justify-center rounded-lg border border-dashed border-slate-700 p-5 text-center text-sm text-slate-400"
        >
          No market-cap samples are available.
        </div>
      ) : (
        <>
          <svg
            viewBox="0 0 100 100"
            role="img"
            aria-label={`Market-cap history for ${symbol}`}
            className="h-56 w-full"
            preserveAspectRatio="none"
          >
            <line
              x1="0"
              y1="10"
              x2="100"
              y2="10"
              stroke="#1e293b"
              strokeWidth="0.6"
            />
            <line
              x1="0"
              y1="52"
              x2="100"
              y2="52"
              stroke="#1e293b"
              strokeWidth="0.6"
            />
            <line
              x1="0"
              y1="94"
              x2="100"
              y2="94"
              stroke="#1e293b"
              strokeWidth="0.6"
            />
            <polyline
              points={polyline}
              fill="none"
              stroke="#22d3ee"
              strokeWidth="1.4"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <div className="mt-2 flex justify-between gap-3 font-mono text-[10px] text-slate-500">
            <span>{formatTimestamp(validPoints[0]!.timestamp)}</span>
            <span>{formatTimestamp(latest!.timestamp)}</span>
          </div>
        </>
      )}
    </section>
  );
}
