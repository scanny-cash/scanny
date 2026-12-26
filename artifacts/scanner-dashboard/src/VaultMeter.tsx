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

export default function VaultMeter({ variant = "landing" }: { variant?: "landing" | "dashboard" }) {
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
    >
      <div className="vault-top">
        <div>
          <div className="vault-kicker">
            <span className="vault-dot" aria-hidden="true" />
            {reached ? "VAULT FULL" : "LIVE VAULT METER"}
          </div>
          <h2 id={headingId} className="vault-title">
            {reached
              ? `${formatMoney(goalUsd)} goal reached!`
              : `Filling the vault to ${formatMoney(goalUsd)}`}
          </h2>
        </div>

        <div className="vault-amounts">
          <div className="vault-current" data-testid="vault-meter-total">
            {loading && !data ? "..." : formatMoney(totalUsd)}
          </div>
          <div className="vault-goal">
            of {formatMoney(goalUsd)} ({progressPct.toFixed(1)}%)
          </div>
        </div>
      </div>

      <div className="vault-bar-wrap">
        <progress
          className={`vault-progress ${reached ? "is-full" : ""}`}
          aria-labelledby={headingId}
          max={goalUsd}
          value={data ? Math.min(totalUsd, goalUsd) : undefined}
          data-testid="vault-meter-progress"
        />
        <div className="vault-ticks" aria-hidden="true">
          <span>{formatTick(0)}</span>
          <span>{formatTick(goalUsd * 0.25)}</span>
          <span>{formatTick(goalUsd * 0.5)}</span>
          <span>{formatTick(goalUsd * 0.75)}</span>
          <span>{formatTick(goalUsd)}</span>
        </div>
      </div>

      <div className="vault-meta" aria-live="polite">
        <div className="vault-status">
          {error && !data ? (
            <span>{error}</span>
          ) : data ? (
            <span>
              {reached
                ? `Target hit (${formatMoney(totalUsd)} in vault).`
                : `${formatMoney(remainingUsd)} to go · ${data.solBalance.toFixed(2)} SOL${
                    data.stableUsd > 0 ? ` + ${formatMoney(data.stableUsd)} USDC/USDT` : ""
                  }`}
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
    </section>
  );
}
