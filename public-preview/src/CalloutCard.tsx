import { Clock3, ExternalLink, ShieldCheck } from "lucide-react";
import CopyAddressButton from "./CopyAddressButton";
import type { CalloutFeedEntry } from "./types";

function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "N/A";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(value / 1_000).toFixed(2)}K`;
  if (abs >= 1) return `$${value.toFixed(2)}`;
  return `$${value.toPrecision(3)}`;
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unknown time"
    : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    certified: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    eligible: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    unqualified: "border-slate-600/50 bg-slate-700/30 text-slate-300",
    revoked: "border-rose-500/30 bg-rose-500/10 text-rose-300",
  };

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${styles[status] ?? styles.unqualified}`}
    >
      {status === "certified" && <ShieldCheck className="h-3 w-3" />}
      {status}
    </span>
  );
}

export default function CalloutCard({ callout }: { callout: CalloutFeedEntry }) {
  const isPositive = (callout.netReturnPct ?? 0) >= 0;

  return (
    <article className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-bold text-white">${callout.symbol}</h3>
            <span className="max-w-[240px] truncate text-xs text-slate-400">
              {callout.name}
            </span>
            {callout.caller && (
              <StatusBadge status={callout.caller.certificationStatus} />
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            {callout.caller
              ? `${callout.caller.displayName} · @${callout.caller.username}`
              : "Caller unavailable"}
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <Clock3 className="h-3.5 w-3.5" />
          {formatTime(callout.calledAt)}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <p className="text-[10px] uppercase tracking-wider text-slate-500">Entry cap</p>
          <p className="mt-1 font-mono text-sm text-slate-200">
            {formatUsd(callout.entryMarketCapUsd)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <p className="text-[10px] uppercase tracking-wider text-slate-500">Current cap</p>
          <p className="mt-1 font-mono text-sm text-slate-200">
            {formatUsd(callout.currentMarketCapUsd)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <p className="text-[10px] uppercase tracking-wider text-slate-500">Current move</p>
          <p className="mt-1 font-mono text-sm text-cyan-300">
            {callout.currentMultiplier.toFixed(2)}×
          </p>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <p className="text-[10px] uppercase tracking-wider text-slate-500">ATH / return</p>
          <p className="mt-1 font-mono text-sm text-cyan-300">
            {callout.athMultiplier.toFixed(2)}×
            <span className={`ml-2 ${isPositive ? "text-emerald-300" : "text-rose-300"}`}>
              {callout.netReturnPct === null
                ? "—"
                : `${isPositive ? "+" : ""}${callout.netReturnPct.toFixed(1)}%`}
            </span>
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate font-mono text-[10px] text-slate-500">{callout.mint}</p>
          <CopyAddressButton
            address={callout.mint}
            label="Copy contract address"
            buttonText="Copy CA"
          />
        </div>
        <a
          href={`https://dexscreener.com/solana/${encodeURIComponent(callout.mint)}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1.5 text-[11px] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
        >
          View token <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </article>
  );
}
