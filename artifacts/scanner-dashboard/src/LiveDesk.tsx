import { useState } from "react";
import { useGetAdminRecommendations, useGetAdminWalletSession } from "@workspace/api-client-react";
import {
  Activity,
  AreaChart,
  Award,
  Clock3,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";
import CopyAddressButton from "./CopyAddressButton";
import type { CalloutFeedEntry } from "./types";
import MarketChartDialog from "./MarketChartDialog";

type LiveDeskProps = {
  callouts: CalloutFeedEntry[];
  certifiedOnly: boolean;
  onCertifiedOnlyChange: (value: boolean) => void;
  onOpenAdmin: () => void;
  lastUpdatedAt: Date | null;
  refreshing: boolean;
};

const panel =
  "flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60";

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
    ? "Unknown"
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function timeAgo(value: string): string {
  const elapsedMinutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  if (elapsedMinutes < 1) return "just now";
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  return `${elapsedHours}h ago`;
}

function UnlockAdminFeeds({ onOpenAdmin }: { onOpenAdmin: () => void }) {
  return (
    <div className="flex min-h-[260px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-700 p-5 text-center">
      <ShieldCheck className="h-6 w-6 text-cyan-300" />
      <p className="mt-3 text-sm font-medium text-slate-200">Private feeds are locked</p>
      <p className="mt-1 max-w-[240px] text-xs leading-5 text-slate-500">
        Connect the allowlisted admin wallet in Caller Admin to see these lists.
      </p>
      <button
        type="button"
        onClick={onOpenAdmin}
        className="mt-4 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20"
      >
        Open Caller Admin
      </button>
    </div>
  );
}

export default function LiveDesk({
  callouts,
  certifiedOnly,
  onCertifiedOnlyChange,
  onOpenAdmin,
  lastUpdatedAt,
  refreshing,
}: LiveDeskProps) {
  const [marketChartCallId, setMarketChartCallId] = useState<number | null>(null);
  const session = useGetAdminWalletSession({
    query: { retry: false },
  });
  const isAuthenticated = session.data?.authenticated === true;
  const recommendations = useGetAdminRecommendations({
    query: {
      enabled: isAuthenticated,
      retry: false,
      refetchInterval: 30_000,
    },
  });
  const visibleCallouts = callouts
    .filter(
      (callout) =>
        !certifiedOnly ||
        callout.caller?.certificationStatus === "certified",
    )
    .slice(0, 50);

  const monetizationCandidates =
    recommendations.data?.monetizationCandidates ?? [];
  const buyCallRecommendations =
    recommendations.data?.buyCallRecommendations ?? [];

  return (
    <section className="mt-4" data-testid="live-desk">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">Live desk</h2>
          <p className="mt-1 text-[11px] text-slate-500">
            Live feeds refresh every 30 seconds.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 text-[10px] text-slate-500">
          <span className={`h-1.5 w-1.5 rounded-full ${refreshing ? "animate-pulse bg-amber-400" : "bg-emerald-400"}`} />
          {refreshing
            ? "Refreshing"
            : lastUpdatedAt
              ? `Updated ${lastUpdatedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
              : "Connecting"}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[1.1fr_0.9fr_1fr]">
        <section
          className={`${panel} h-[430px] lg:h-[calc(100vh-350px)] lg:min-h-[360px] lg:max-h-[720px]`}
          data-testid="live-desk-callouts"
        >
          <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-3 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-cyan-300" />
                <h3 className="text-xs font-semibold text-slate-100">Live callouts</h3>
                <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[9px] text-slate-400">
                  {visibleCallouts.length}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-slate-500">Discord and Telegram · newest first</p>
            </div>
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[10px] text-slate-400">
              <input
                type="checkbox"
                checked={certifiedOnly}
                onChange={(event) => onCertifiedOnlyChange(event.target.checked)}
                className="accent-emerald-500"
              />
              Certified
            </label>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
            {visibleCallouts.length ? (
              visibleCallouts.map((callout) => (
                <article
                  key={callout.id}
                  data-testid={`live-desk-callout-${callout.id}`}
                  className="rounded-lg border border-slate-800 bg-slate-950/50 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-white">
                        ${callout.symbol}
                        <span className="ml-1.5 font-normal text-slate-500">{callout.name}</span>
                      </p>
                      <p className="mt-1 truncate text-[10px] text-slate-400">
                        {callout.caller
                          ? `${callout.caller.displayName} · @${callout.caller.username}`
                          : "Caller unavailable"}
                      </p>
                    </div>
                    <time className="shrink-0 text-[9px] text-slate-500" title={new Date(callout.calledAt).toLocaleString()}>
                      {timeAgo(callout.calledAt)}
                    </time>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 border-t border-slate-800/80 pt-2 text-[9px]">
                    <span className="text-slate-500">
                      Entry <b className="mt-0.5 block font-mono text-slate-300">{formatUsd(callout.entryMarketCapUsd)}</b>
                    </span>
                    <span className="text-slate-500">
                      Current <b className="mt-0.5 block font-mono text-slate-300">{formatUsd(callout.currentMarketCapUsd)}</b>
                    </span>
                    <span className="text-slate-500">
                      Move <b className="mt-0.5 block font-mono text-cyan-200">{callout.currentMultiplier.toFixed(2)}×</b>
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <code className="min-w-0 truncate font-mono text-[9px] text-slate-600">
                      {callout.mint}
                    </code>
                    <div className="flex shrink-0 gap-1.5">
                      <CopyAddressButton
                        address={callout.mint}
                        label="Copy contract address"
                        buttonText="Copy CA"
                      />
                      {isAuthenticated && (
                        <button
                          type="button"
                          aria-label={`View market-cap chart for ${callout.symbol}`}
                          data-testid={`button-live-callout-chart-${callout.id}`}
                          onClick={() => setMarketChartCallId(callout.id)}
                          className="inline-flex items-center justify-center rounded-md border border-cyan-500/30 px-2 py-1.5 text-cyan-200 hover:bg-cyan-500/10"
                        >
                          <AreaChart className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <a
                        href={`https://dexscreener.com/solana/${encodeURIComponent(callout.mint)}`}
                        target="_blank"
                        rel="noreferrer"
                        aria-label="Inspect token on DexScreener"
                        title="Inspect token"
                        className="inline-flex items-center justify-center rounded-md border border-slate-700 px-2 py-1.5 text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                </article>
              ))
            ) : (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                <TrendingUp className="h-5 w-5 text-slate-600" />
                <p className="mt-2 text-xs text-slate-400">No matching callouts</p>
                <p className="mt-1 text-[10px] text-slate-600">New activity appears here as bots receive it.</p>
              </div>
            )}
          </div>
        </section>

        <section
          className={`${panel} h-[430px] lg:h-[calc(100vh-350px)] lg:min-h-[360px] lg:max-h-[720px]`}
          data-testid="live-desk-monetization"
        >
          <div className="border-b border-slate-800 px-3 py-3">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-amber-300" />
              <h3 className="text-xs font-semibold text-slate-100">Monetization queue</h3>
              {isAuthenticated && (
                <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[9px] text-slate-400">
                  {monetizationCandidates.length}
                </span>
              )}
            </div>
            <p className="mt-1 text-[10px] text-slate-500">People ready for your review</p>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
            {session.isLoading || (isAuthenticated && recommendations.isLoading) ? (
              <div className="space-y-2 p-1">
                {[1, 2, 3].map((item) => (
                  <div key={item} className="h-16 animate-pulse rounded-lg bg-slate-800/70" />
                ))}
              </div>
            ) : !isAuthenticated ? (
              <UnlockAdminFeeds onOpenAdmin={onOpenAdmin} />
            ) : recommendations.isError ? (
              <button
                type="button"
                onClick={() => void recommendations.refetch()}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-amber-500/20 p-4 text-xs text-amber-200"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry private feed
              </button>
            ) : monetizationCandidates.length ? (
              monetizationCandidates.slice(0, 12).map((entry, index) => (
                <article
                  key={entry.caller.id}
                  data-testid={`live-desk-monetization-${entry.caller.id}`}
                  className="rounded-lg border border-slate-800 bg-slate-950/50 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-100">
                        <span className="mr-1.5 font-mono text-cyan-400">#{index + 1}</span>
                        {entry.caller.displayName || entry.caller.username}
                      </p>
                      <p className="mt-1 truncate text-[10px] text-slate-500">
                        @{entry.caller.username}
                      </p>
                    </div>
                    <Award className="h-4 w-4 shrink-0 text-emerald-300" />
                  </div>
                  <div className="mt-2 flex items-center justify-between border-t border-slate-800/80 pt-2 text-[10px]">
                    <span className="text-slate-400">{entry.allTimeCalls} calls</span>
                    <span className="font-mono text-emerald-300">{entry.certification.hitRatePct.toFixed(1)}% hit rate (1.5×+)</span>
                  </div>
                </article>
              ))
            ) : (
              <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                No caller currently meets the qualification rules.
              </div>
            )}
          </div>
        </section>

        <section
          className={`${panel} h-[430px] lg:h-[calc(100vh-350px)] lg:min-h-[360px] lg:max-h-[720px]`}
          data-testid="live-desk-buy-calls"
        >
          <div className="border-b border-slate-800 px-3 py-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-cyan-300" />
              <h3 className="text-xs font-semibold text-slate-100">
                {isAuthenticated ? "Recommended calls to buy" : "Certified caller feed"}
              </h3>
              {isAuthenticated && (
                <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[9px] text-slate-400">
                  {buyCallRecommendations.length}
                </span>
              )}
            </div>
            <p className="mt-1 text-[10px] text-slate-500">
              {isAuthenticated
                ? "Ranked recent calls · last 24 hours"
                : "Recent caller activity · last 24 hours"}
            </p>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
            {session.isLoading || (isAuthenticated && recommendations.isLoading) ? (
              <div className="space-y-2 p-1">
                {[1, 2, 3].map((item) => (
                  <div key={item} className="h-24 animate-pulse rounded-lg bg-slate-800/70" />
                ))}
              </div>
            ) : !isAuthenticated ? (
              <UnlockAdminFeeds onOpenAdmin={onOpenAdmin} />
            ) : recommendations.isError ? (
              <button
                type="button"
                onClick={() => void recommendations.refetch()}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-amber-500/20 p-4 text-xs text-amber-200"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry private feed
              </button>
            ) : buyCallRecommendations.length ? (
              buyCallRecommendations.slice(0, 12).map((item, index) => (
                <article
                  key={item.id}
                  data-testid={`live-desk-buy-call-${item.id}`}
                  className="rounded-lg border border-slate-800 bg-slate-950/50 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-100">
                        <span className="mr-1.5 font-mono text-cyan-400">#{index + 1}</span>
                        ${item.symbol}
                        <span className="ml-1.5 font-normal text-slate-500">{item.name}</span>
                      </p>
                      <p className="mt-1 truncate text-[10px] text-slate-400">
                        {item.caller.displayName || item.caller.username} · {item.caller.hitRatePct.toFixed(1)}% hits (1.5×+)
                      </p>
                    </div>
                    <time className="shrink-0 text-[9px] text-slate-500" title={new Date(item.calledAt).toLocaleString()}>
                      {timeAgo(item.calledAt)}
                    </time>
                  </div>
                  <p className="mt-2 text-[9px] text-slate-500">
                    {item.currentMultiplier.toFixed(2)}× · {item.scan ? `${item.scan.riskLevel} risk` : "No post-call scan"}
                    {item.scan ? ` · ${formatUsd(item.scan.liquidityUsd)} liquidity` : ""}
                  </p>
                  <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2">
                    <code className="min-w-0 truncate font-mono text-[9px] text-slate-600">
                      {item.mint}
                    </code>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <CopyAddressButton
                        address={item.mint}
                        label="Copy contract address"
                        buttonText="Copy CA"
                      />
                      <button
                        type="button"
                        aria-label={`View market-cap chart for ${item.symbol}`}
                        data-testid={`button-live-recommendation-chart-${item.id}`}
                        onClick={() => setMarketChartCallId(item.id)}
                        className="inline-flex items-center justify-center rounded-md border border-cyan-500/30 px-2 py-1.5 text-cyan-200 hover:bg-cyan-500/10"
                      >
                        <AreaChart className="h-3.5 w-3.5" />
                      </button>
                      <a
                        href={`https://solscan.io/token/${encodeURIComponent(item.mint)}`}
                        target="_blank"
                        rel="noreferrer"
                        aria-label="Inspect token on Solscan"
                        title="Inspect token"
                        className="inline-flex rounded-md border border-slate-700 px-2 py-1.5 text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                  {item.scan?.riskFlags.length ? (
                    <p className="mt-2 line-clamp-2 text-[9px] text-rose-200/80">
                      {item.scan.riskFlags.join(" · ")}
                    </p>
                  ) : null}
                </article>
              ))
            ) : (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                <Clock3 className="h-5 w-5 text-slate-600" />
                <p className="mt-2 text-xs text-slate-400">No recent certified calls</p>
                <p className="mt-1 text-[10px] text-slate-600">New recommendations appear as calls arrive.</p>
              </div>
            )}
          </div>
        </section>
      </div>
      <MarketChartDialog
        callId={isAuthenticated ? marketChartCallId : null}
        onClose={() => setMarketChartCallId(null)}
      />
    </section>
  );
}
