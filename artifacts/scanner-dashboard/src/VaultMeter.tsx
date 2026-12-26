import { useCallback, useEffect, useId, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";

export interface VaultMeterData {
  walletAddress: string;
  solscanUrl: string;
  goalUsd: number;
  totalUsd: number;
  remainingUsd: number;
  progressPct: number;
  reached: boolean;
  solBalance: number;
  solPriceUsd: number;
  solUsd: number;
  stableUsd: number;
  updatedAt: string;
  stale: boolean;
}

const POLL_MS = 30_000;

function formatMoney(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  }).format(value);
}

function formatTick(value: number): string {
  if (value === 0) return "$0";
  if (value >= 1000) {
    const k = value / 1000;
    return `$${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return `$${Math.round(value)}`;
}

function shortAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

const TANK = { x: 62, y: 40, width: 108, height: 208 } as const;
const WAVE_AMPLITUDE = 3;
const LAYER_GAP = 2;

/**
 * The vault drawn as a straight-sided tank whose full height is the goal, so
 * the liquid level reads directly as progress. SOL sits at the bottom and
 * stablecoins stack on top, each sized by its dollar value.
 */
function VaultTank({
  data,
  goalUsd,
}: {
  data: VaultMeterData | null;
  goalUsd: number;
}) {
  const clipId = useId();
  const [risen, setRisen] = useState(false);
  const hasData = data !== null;

  useEffect(() => {
    if (!hasData) return;
    // Start hidden below the window, then rise once so the first paint animates.
    const frame = window.requestAnimationFrame(() => setRisen(true));
    return () => window.cancelAnimationFrame(frame);
  }, [hasData]);

  const solUsd = Math.max(0, data?.solUsd ?? 0);
  const stableUsd = Math.max(0, data?.stableUsd ?? 0);
  const totalUsd = solUsd + stableUsd;
  // Past the goal the tank is simply full; the split keeps its proportions.
  const scale = totalUsd > goalUsd && totalUsd > 0 ? goalUsd / totalUsd : 1;
  const solHeight = goalUsd > 0 ? (solUsd * scale * TANK.height) / goalUsd : 0;
  const stableHeight = goalUsd > 0 ? (stableUsd * scale * TANK.height) / goalUsd : 0;
  const bottom = TANK.y + TANK.height;
  const solTop = bottom - solHeight;
  const gap = solHeight > 0 && stableHeight > LAYER_GAP ? LAYER_GAP : 0;
  const stableTop = solTop - stableHeight;
  const surfaceY = stableHeight > 0 ? stableTop : solTop;
  const filledHeight = bottom - surfaceY;
  const showWave = filledHeight >= 8 && filledHeight < TANK.height - WAVE_AMPLITUDE;
  const surfaceClass = stableHeight > 0 ? "vault-layer-stable" : "vault-layer-sol";

  // Two wavelengths wider than the window so it can slide one wavelength forever.
  const wavelength = 54;
  let wave = `M ${TANK.x - wavelength} ${surfaceY}`;
  for (let x = TANK.x - wavelength; x < TANK.x + TANK.width + wavelength; x += wavelength) {
    wave += ` q ${wavelength / 4} ${-WAVE_AMPLITUDE * 2} ${wavelength / 2} 0 t ${wavelength / 2} 0`;
  }
  wave += ` v ${WAVE_AMPLITUDE + 2} H ${TANK.x - wavelength} Z`;

  const marks = [0.25, 0.5, 0.75, 1];

  return (
    <svg
      className="vault-tank"
      viewBox="0 0 280 300"
      role="img"
      aria-label={
        data
          ? `Vault tank filled to ${Math.min(100, data.progressPct).toFixed(1)}% of the ${formatMoney(goalUsd)} goal`
          : "Vault tank, loading"
      }
      data-testid="vault-tank"
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={TANK.x} y={TANK.y} width={TANK.width} height={TANK.height} rx="12" />
        </clipPath>
      </defs>

      {/* Safe body with the site's hard drop shadow */}
      <rect className="vault-tank-shadow" x="44" y="18" width="220" height="264" rx="28" />
      <rect className="vault-tank-body" x="44" y="10" width="220" height="264" rx="28" />
      <rect className="vault-tank-slot" x="98" y="20" width="36" height="7" rx="3.5" />
      {[
        [60, 26],
        [248, 26],
        [60, 258],
        [248, 258],
      ].map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} className="vault-tank-rivet" cx={cx} cy={cy} r="3.5" />
      ))}

      {/* Window */}
      <rect
        className="vault-tank-glass"
        x={TANK.x}
        y={TANK.y}
        width={TANK.width}
        height={TANK.height}
        rx="12"
      />
      <g clipPath={`url(#${clipId})`}>
        <g className={`vault-liquid ${risen ? "is-risen" : ""}`}>
          {solHeight > 0 && (
            <rect
              className="vault-layer-sol"
              x={TANK.x}
              y={solTop + gap}
              width={TANK.width}
              height={Math.max(0, solHeight - gap)}
            >
              <title>{`SOL: ${data?.solBalance.toFixed(2)} SOL · ${formatMoney(solUsd)}`}</title>
            </rect>
          )}
          {stableHeight > 0 && (
            <rect
              className="vault-layer-stable"
              x={TANK.x}
              y={stableTop}
              width={TANK.width}
              height={stableHeight}
            >
              <title>{`USDC/USDT: ${formatMoney(stableUsd)}`}</title>
            </rect>
          )}
          {showWave && <path className={`vault-wave ${surfaceClass}`} d={wave} />}
        </g>
        {marks.slice(0, 3).map((mark) => (
          <line
            key={mark}
            className="vault-tank-gridline"
            x1={TANK.x}
            x2={TANK.x + TANK.width}
            y1={bottom - TANK.height * mark}
            y2={bottom - TANK.height * mark}
          />
        ))}
        <rect className="vault-tank-sheen" x={TANK.x + 10} y={TANK.y + 12} width="9" height="72" rx="4.5" />
      </g>
      <rect
        className="vault-tank-frame"
        x={TANK.x}
        y={TANK.y}
        width={TANK.width}
        height={TANK.height}
        rx="12"
      />

      {/* Goal scale: the top of the window is the goal */}
      {marks.map((mark) => (
        <text
          key={mark}
          className="vault-tank-tick"
          x="38"
          y={bottom - TANK.height * mark}
          textAnchor="end"
          dominantBaseline="middle"
        >
          {formatTick(goalUsd * mark)}
        </text>
      ))}

      {/* Door wheel */}
      <g className="vault-tank-wheel">
        <circle cx="217" cy="118" r="27" />
        {[0, 60, 120].map((angle) => (
          <line
            key={angle}
            x1="193"
            x2="241"
            y1="118"
            y2="118"
            transform={`rotate(${angle} 217 118)`}
          />
        ))}
        <circle className="vault-tank-hub" cx="217" cy="118" r="7" />
      </g>
      <rect className="vault-tank-handle" x="207" y="176" width="20" height="56" rx="10" />
    </svg>
  );
}

export default function VaultMeter({
  variant = "landing",
  motionPaused = false,
}: {
  variant?: "landing" | "dashboard";
  /** Freezes decorative motion; the landing page passes its pause control. */
  motionPaused?: boolean;
}) {
  const headingId = useId();
  const [data, setData] = useState<VaultMeterData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const response = await fetch("/api/vault/meter", { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const snapshot = (await response.json()) as VaultMeterData;
      setData(snapshot);
      setError(null);
    } catch {
      setError("Could not load live vault balance right now.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const goalUsd = data?.goalUsd ?? 10_000;
  const totalUsd = data?.totalUsd ?? 0;
  const remainingUsd = data?.remainingUsd ?? goalUsd;
  const progressPct = data?.progressPct ?? 0;
  const reached = data?.reached ?? false;

  if (variant === "dashboard") {
    return (
      <section
        className="scanny-panel mt-3 rounded-2xl p-4 sm:p-5"
        aria-labelledby={headingId}
        data-testid="vault-meter"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 id={headingId} className="scanny-label text-scanny-accent">
                Vault meter · {formatMoney(goalUsd)} target
              </h2>
              {reached && (
                <span className="rounded-full border border-scanny-accent/40 bg-scanny-accent/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-scanny-accent">
                  Goal reached
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-2">
              <span className="scanny-display scanny-num text-2xl font-bold text-white">
                {loading && !data ? "Loading..." : formatMoney(totalUsd)}
              </span>
              <span className="font-mono text-xs text-scanny-muted">
                / {formatMoney(goalUsd)} ({progressPct.toFixed(1)}%)
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-scanny-muted">
            {data && (
              <a
                href={data.solscanUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[11px] text-scanny-cyan hover:underline"
              >
                {shortAddress(data.walletAddress)}
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={refreshing}
              className="scanny-btn min-h-8 px-2.5 text-[11px]"
              aria-label="Refresh vault balance"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        <progress
          className={`vault-progress vault-progress-dashboard mt-3 ${reached ? "is-full" : ""}`}
          aria-labelledby={headingId}
          max={goalUsd}
          value={data ? Math.min(totalUsd, goalUsd) : undefined}
        />

        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-scanny-muted"
          aria-live="polite"
        >
          {error && !data ? (
            <span className="text-scanny-rose">{error}</span>
          ) : data ? (
            <>
              <span className="font-mono">
                {data.solBalance.toFixed(3)} SOL ({formatMoney(data.solUsd)})
                {data.stableUsd > 0 ? ` + ${formatMoney(data.stableUsd)} stables` : ""}
              </span>
              <span>
                {reached
                  ? "Vault target hit!"
                  : `${formatMoney(remainingUsd)} left to hit ${formatMoney(goalUsd)}`}
              </span>
            </>
          ) : (
            <span>Checking on-chain vault balance...</span>
          )}
        </div>
      </section>
    );
  }

  return (
    <section
      className={`vault-card ${reached ? "vault-card-reached" : ""}`}
      aria-labelledby={headingId}
      data-testid="vault-meter"
      data-motion={motionPaused ? "paused" : "running"}
    >
      <div className="vault-body">
        <VaultTank data={data} goalUsd={goalUsd} />

        <div className="vault-copy">
          <div className="vault-top">
            <div>
              <div className="vault-kicker">
                <span className="vault-dot" aria-hidden="true" />
                {reached ? "VAULT FULL" : "LIVE VAULT"}
              </div>
              <h2 id={headingId} className="vault-title">
                {reached
                  ? `${formatMoney(goalUsd)} goal reached!`
                  : `Filling the vault to ${formatMoney(goalUsd)}`}
              </h2>
            </div>

            <div className="vault-amounts">
              <div className="vault-current" data-testid="vault-meter-total">
                {data ? formatMoney(totalUsd) : loading ? "..." : "\u2014"}
              </div>
              <div className="vault-goal">
                of {formatMoney(goalUsd)}
                {data ? ` (${progressPct.toFixed(1)}%)` : ""}
              </div>
            </div>
          </div>

          {/* The tank is the visible meter; this keeps it readable to assistive tech. */}
          <progress
            className="vault-sr-only"
            aria-labelledby={headingId}
            max={goalUsd}
            value={data ? Math.min(totalUsd, goalUsd) : undefined}
            data-testid="vault-meter-progress"
          />

          {data && (
            <dl className="vault-breakdown" data-testid="vault-breakdown">
              <div className="vault-breakdown-row">
                <dt>
                  <span className="vault-swatch vault-layer-sol" aria-hidden="true" />
                  SOL
                </dt>
                <dd>
                  {formatMoney(data.solUsd)}
                  <span className="vault-breakdown-note">
                    {data.solBalance.toFixed(2)} SOL at {formatMoney(data.solPriceUsd)}
                  </span>
                </dd>
              </div>
              {data.stableUsd > 0 && (
                <div className="vault-breakdown-row">
                  <dt>
                    <span className="vault-swatch vault-layer-stable" aria-hidden="true" />
                    USDC / USDT
                  </dt>
                  <dd>{formatMoney(data.stableUsd)}</dd>
                </div>
              )}
            </dl>
          )}

          <div className="vault-meta" aria-live="polite">
            <div className="vault-status">
              {error && !data ? (
                <span>{error}</span>
              ) : data ? (
                <span>
                  {reached
                    ? `Target hit (${formatMoney(totalUsd)} in vault).`
                    : `${formatMoney(remainingUsd)} to go`}
                  {data.stale ? " (cached)" : ""}
                </span>
              ) : (
                <span>Checking live Solana vault balance...</span>
              )}
            </div>

            <div className="vault-links">
              {data && (
                <a
                  className="vault-address"
                  href={data.solscanUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`View ${data.walletAddress} on Solscan`}
                >
                  Vault: {shortAddress(data.walletAddress)}
                  <ExternalLink size={14} aria-hidden="true" />
                </a>
              )}
              <button
                type="button"
                className="vault-refresh"
                onClick={() => void load(true)}
                disabled={refreshing}
                aria-label="Refresh vault meter"
              >
                <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} aria-hidden="true" />
                Refresh
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
