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
  "scanny-panel flex min-h-0 flex-col overflow-hidden rounded-2xl";

function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "N/A";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(value / 1_000).toFixed(2)}K`;
  if (abs >= 1) return `$${value.toFixed(2)}`;
  return `$${value.toPrecision(3)}`;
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
    <div className="flex min-h-[200px] flex-col items-center justify-center rounded-lg border border-dashed border-scanny-border p-4 text-center">
      <ShieldCheck className="h-5 w-5 text-scanny-cyan" />
      <p className="mt-2 text-sm font-medium text-scanny-text">Private feeds are locked</p>
      <p className="mt-1 max-w-[220px] text-[11px] leading-5 text-scanny-faint">
        Connect the allowlisted admin wallet in Caller Admin to see these lists.
      </p>
      <button
        type="button"
        onClick={onOpenAdmin}
        className="mt-3 min-h-11 rounded-lg border border-scanny-cyan/30 bg-scanny-cyan/10 px-3 py-2 text-xs font-medium text-scanny-cyan hover:bg-scanny-cyan/20"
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
  // Recommendations are a team-only feed; viewers and server owners still get
  // the read-only board.
  const isTeam = isAuthenticated && session.data?.role === "team";
  const recommendations = useGetAdminRecommendations({
    query: {
      enabled: isTeam,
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
    <section className="mt-3" data-testid="live-desk">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="scanny-display text-base font-semibold tracking-tight text-white">Live desk</h2>
          <p className="mt-0.5 text-[11px] text-scanny-faint">
            Dense ops view · refreshes every 30 seconds
          </p>
        </div>
        <div className="inline-flex items-center gap-2 text-[10px] text-scanny-faint">
          <span className={`h-1.5 w-1.5 rounded-full ${refreshing ? "animate-pulse bg-scanny-amber" : "bg-scanny-accent"}`} />
          {refreshing
            ? "Refreshing"
            : lastUpdatedAt
              ? `Updated ${lastUpdatedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
              : "Connecting"}
        </div>
      </div>

      <div className="grid gap-2 lg:grid-cols-[1.1fr_0.9fr_1fr]">
        <section
          className={`${panel} h-[400px] lg:h-[calc(100vh-300px)] lg:min-h-[320px] lg:max-h-[760px]`}
          data-testid="live-desk-callouts"
        >
          <div className="flex items-center justify-between gap-2 border-b border-scanny-border/80 bg-scanny-surface-muted/40 px-3 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Activity className="h-3.5 w-3.5 text-scanny-accent" />
                <h3 className="text-xs font-semibold text-scanny-text">Live callouts</h3>
                <span className="rounded-full border border-scanny-border bg-scanny-surface-raised px-1.5 py-0.5 font-mono text-[9px] text-scanny-muted">
                  {visibleCallouts.length}
                </span>
              </div>
              <p className="mt-0.5 text-[10px] text-scanny-faint">Discord and Telegram · newest first</p>
            </div>
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[10px] text-scanny-muted">
              <input
                type="checkbox"
                checked={certifiedOnly}
                onChange={(event) => onCertifiedOnlyChange(event.target.checked)}
                className="accent-[var(--scanny-accent)]"
              />
              Certified
            </label>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-1.5">
            {visibleCallouts.length ? (
              visibleCallouts.map((callout) => (
                <article
                  key={callout.id}
                  data-testid={`live-desk-callout-${callout.id}`}
                  className="scanny-fade-in rounded-xl border border-scanny-border/80 bg-scanny-surface-muted/60 p-3 transition hover:border-scanny-border-strong"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-scanny-text">
                        ${callout.symbol}
                        <span className="ml-1.5 text-[11px] font-normal text-scanny-faint">{callout.name}</span>
                      </p>
                      <p className="mt-0.5 truncate text-[10px] text-scanny-muted">
                        {callout.caller
                          ? `${callout.caller.displayName} · @${callout.caller.username}`
                          : "Caller unavailable"}
                      </p>
                    </div>
                    <time className="shrink-0 text-[9px] text-scanny-faint" title={new Date(callout.calledAt).toLocaleString()}>
                      {timeAgo(callout.calledAt)}
                    </time>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-1.5 border-t border-scanny-border/70 pt-2 text-[9px]">
                    <span className="text-scanny-faint">
                      Entry <b className="mt-0.5 block font-mono text-scanny-muted">{formatUsd(callout.entryMarketCapUsd)}</b>
                    </span>
                    <span className="text-scanny-faint">
                      Current <b className="mt-0.5 block font-mono text-scanny-muted">{formatUsd(callout.currentMarketCapUsd)}</b>
                    </span>
                    <span className="text-scanny-faint">
                      Move <b className="mt-0.5 block font-mono text-scanny-cyan">{callout.currentMultiplier.toFixed(2)}×</b>
                    </span>
                    <span className="col-span-2 mt-1">
                      <span className="scanny-meter block">
                        <span
                          style={{
                            width: `${Math.min(100, Math.max(6, (callout.athMultiplier / 5) * 100))}%`,
                          }}
                        />
                      </span>
                    </span>
                    <span className="text-right text-[9px] text-scanny-faint">
                      ATH <b className="font-mono text-scanny-cyan">{callout.athMultiplier.toFixed(2)}×</b>
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <code className="min-w-0 truncate font-mono text-[9px] text-scanny-faint">
                      {callout.mint}
                    </code>
                    <div className="flex shrink-0 gap-1">
                      <CopyAddressButton
                        address={callout.mint}
                        label="Copy contract address"
                        buttonText="Copy CA"
                      />
                      {isTeam && (
                        <button
                          type="button"
                          aria-label={`View market-cap chart for ${callout.symbol}`}
                          data-testid={`button-live-callout-chart-${callout.id}`}
                          onClick={() => setMarketChartCallId(callout.id)}
                          className="inline-flex min-h-9 items-center justify-center rounded-md border border-scanny-cyan/30 px-2 py-1 text-scanny-cyan hover:bg-scanny-cyan/10"
                        >
                          <AreaChart className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <a
                        href={`https://www.geckoterminal.com/solana/tokens/${encodeURIComponent(callout.mint)}`}
                        target="_blank"
                        rel="noreferrer"
                        aria-label="Inspect token on GeckoTerminal"
                        title="Inspect token"
                        className="inline-flex min-h-9 items-center justify-center rounded-md border border-scanny-border px-2 py-1 text-scanny-muted hover:border-scanny-cyan/40 hover:text-scanny-cyan"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                </article>
              ))
            ) : (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                <TrendingUp className="h-5 w-5 text-scanny-faint" />
                <p className="mt-2 text-xs text-scanny-muted">No matching callouts</p>
                <p className="mt-1 text-[10px] text-scanny-faint">New activity appears here as bots receive it.</p>
              </div>
            )}
          </div>
        </section>

        <section
          className={`${panel} h-[400px] lg:h-[calc(100vh-300px)] lg:min-h-[320px] lg:max-h-[760px]`}
          data-testid="live-desk-monetization"
        >
          <div className="border-b border-scanny-border/80 bg-scanny-surface-muted/40 px-3 py-2.5">
            <div className="flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5 text-scanny-amber" />
              <h3 className="text-xs font-semibold text-scanny-text">Monetization queue</h3>
              {isTeam && (
                <span className="rounded-full bg-scanny-surface-raised px-1.5 py-0.5 font-mono text-[9px] text-scanny-faint">
                  {monetizationCandidates.length}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[10px] text-scanny-faint">People ready for your review</p>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-1.5">
            {session.isLoading || (isTeam && recommendations.isLoading) ? (
              <div className="space-y-1.5 p-1">
                {[1, 2, 3].map((item) => (
                  <div key={item} className="h-14 animate-pulse rounded-lg bg-scanny-surface-raised/80" />
                ))}
              </div>
            ) : !isTeam ? (
              <UnlockAdminFeeds onOpenAdmin={onOpenAdmin} />
            ) : recommendations.isError ? (
              <button
                type="button"
                onClick={() => void recommendations.refetch()}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-scanny-amber/20 p-3 text-xs text-scanny-amber"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry private feed
              </button>
            ) : monetizationCandidates.length ? (
              monetizationCandidates.slice(0, 12).map((entry, index) => (
                <article
                  key={entry.caller.id}
                  data-testid={`live-desk-monetization-${entry.caller.id}`}
                  className="scanny-fade-in rounded-xl border border-scanny-border/80 bg-scanny-surface-muted/60 p-3 transition hover:border-scanny-border-strong"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-scanny-text">
                        <span className="mr-1.5 font-mono text-scanny-cyan">#{index + 1}</span>
                        {entry.caller.displayName || entry.caller.username}
                      </p>
                      <p className="mt-0.5 truncate text-[9px] text-scanny-faint">
                        @{entry.caller.username}
                      </p>
                    </div>
                    <Award className="h-3.5 w-3.5 shrink-0 text-scanny-accent" />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between border-t border-scanny-border/80 pt-1.5 text-[10px]">
                    <span className="text-scanny-muted">{entry.allTimeCalls} calls</span>
                    <span className="font-mono text-scanny-accent">{entry.certification.hitRatePct.toFixed(1)}% hit rate (1.5×+)</span>
                  </div>
                </article>
              ))
            ) : (
              <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-scanny-border p-4 text-center text-xs text-scanny-faint">
                No caller currently meets the qualification rules.
              </div>
            )}
          </div>
        </section>

        <section
          className={`${panel} h-[400px] lg:h-[calc(100vh-300px)] lg:min-h-[320px] lg:max-h-[760px]`}
          data-testid="live-desk-buy-calls"
        >
          <div className="border-b border-scanny-border/80 bg-scanny-surface-muted/40 px-3 py-2.5">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-scanny-cyan" />
              <h3 className="text-xs font-semibold text-scanny-text">
                {isTeam ? "Recommended calls to buy" : "Certified caller feed"}
              </h3>
              {isTeam && (
                <span className="rounded-full bg-scanny-surface-raised px-1.5 py-0.5 font-mono text-[9px] text-scanny-faint">
                  {buyCallRecommendations.length}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[10px] text-scanny-faint">
              {isTeam
                ? "Ranked recent calls · last 24 hours"
                : "Recent caller activity · last 24 hours"}
            </p>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-1.5">
            {session.isLoading || (isTeam && recommendations.isLoading) ? (
              <div className="space-y-1.5 p-1">
                {[1, 2, 3].map((item) => (
                  <div key={item} className="h-20 animate-pulse rounded-lg bg-scanny-surface-raised/80" />
                ))}
              </div>
            ) : !isTeam ? (
              <UnlockAdminFeeds onOpenAdmin={onOpenAdmin} />
            ) : recommendations.isError ? (
              <button
                type="button"
                onClick={() => void recommendations.refetch()}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-scanny-amber/20 p-3 text-xs text-scanny-amber"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry private feed
              </button>
            ) : buyCallRecommendations.length ? (
              buyCallRecommendations.slice(0, 12).map((item, index) => (
                <article
                  key={item.id}
                  data-testid={`live-desk-buy-call-${item.id}`}
                  className="scanny-fade-in rounded-xl border border-scanny-border/80 bg-scanny-surface-muted/60 p-3 transition hover:border-scanny-border-strong"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-scanny-text">
                        <span className="mr-1.5 font-mono text-scanny-cyan">#{index + 1}</span>
                        ${item.symbol}
                        <span className="ml-1.5 font-normal text-scanny-faint">{item.name}</span>
                      </p>
                      <p className="mt-0.5 truncate text-[9px] text-scanny-muted">
                        {item.caller.displayName || item.caller.username} · {item.caller.hitRatePct.toFixed(1)}% hits (1.5×+)
                      </p>
                    </div>
                    <time className="shrink-0 text-[9px] text-scanny-faint" title={new Date(item.calledAt).toLocaleString()}>
                      {timeAgo(item.calledAt)}
                    </time>
                  </div>
                  <p className="mt-1.5 text-[9px] text-scanny-faint">
                    {item.currentMultiplier.toFixed(2)}× · {item.scan ? `${item.scan.riskLevel} risk` : "No post-call scan"}
                    {item.scan ? ` · ${formatUsd(item.scan.liquidityUsd)} liquidity` : ""}
                  </p>
                  <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-scanny-border/80 pt-1.5">
                    <code className="min-w-0 truncate font-mono text-[9px] text-scanny-faint">
                      {item.mint}
                    </code>
                    <div className="flex shrink-0 items-center gap-1">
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
                        className="inline-flex min-h-9 items-center justify-center rounded-md border border-scanny-cyan/30 px-2 py-1 text-scanny-cyan hover:bg-scanny-cyan/10"
                      >
                        <AreaChart className="h-3.5 w-3.5" />
                      </button>
                      <a
                        href={`https://solscan.io/token/${encodeURIComponent(item.mint)}`}
                        target="_blank"
                        rel="noreferrer"
                        aria-label="Inspect token on Solscan"
                        title="Inspect token"
                        className="inline-flex min-h-9 rounded-md border border-scanny-border px-2 py-1 text-scanny-muted hover:border-scanny-cyan/40 hover:text-scanny-cyan"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                  {item.scan?.riskFlags.length ? (
                    <p className="mt-1.5 line-clamp-2 text-[9px] text-scanny-rose/80">
                      {item.scan.riskFlags.join(" · ")}
                    </p>
                  ) : null}
                </article>
              ))
            ) : (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                <Clock3 className="h-5 w-5 text-scanny-faint" />
                <p className="mt-2 text-xs text-scanny-muted">No recent certified calls</p>
                <p className="mt-1 text-[10px] text-scanny-faint">New recommendations appear as calls arrive.</p>
              </div>
            )}
          </div>
        </section>
      </div>
      <MarketChartDialog
        callId={isTeam ? marketChartCallId : null}
        onClose={() => setMarketChartCallId(null)}
      />
    </section>
  );
}
