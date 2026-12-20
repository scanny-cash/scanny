import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Award,
  Bot,
  Clock3,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";
import AdminPanel from "./AdminPanel";
import CopyAddressButton from "./CopyAddressButton";
import LiveDesk from "./LiveDesk";
import type {
  CalloutFeedEntry,
  LeaderboardEntry,
  OverviewResponse,
} from "./types";

type TabId = "desk" | "feed" | "leaderboard" | "admin";
type Timeframe = "7d" | "30d" | "all";
type SortBy = "hitRate" | "aggregateReturn" | "avgAth" | "calls";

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

function CalloutCard({ callout }: { callout: CalloutFeedEntry }) {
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

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>("desk");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [callouts, setCallouts] = useState<CalloutFeedEntry[]>([]);
  const [timeframe, setTimeframe] = useState<Timeframe>("all");
  const [sortBy, setSortBy] = useState<SortBy>("hitRate");
  const [certifiedOnly, setCertifiedOnly] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    setLoadError(null);
    try {
      const [overviewResponse, leaderboardResponse, callsResponse] =
        await Promise.all([
          fetch("/api/overview"),
          fetch(`/api/callers/leaderboard?timeframe=${timeframe}&sortBy=${sortBy}`),
          fetch("/api/calls"),
        ]);

      if (!overviewResponse.ok || !leaderboardResponse.ok || !callsResponse.ok) {
        throw new Error("Could not load the live caller data.");
      }

      const [overviewData, leaderboardData, callsData] = await Promise.all([
        overviewResponse.json(),
        leaderboardResponse.json(),
        callsResponse.json(),
      ]);
      setOverview(overviewData);
      setLeaderboard(leaderboardData.entries ?? []);
      setCallouts(callsData.calls ?? []);
      setLastUpdatedAt(new Date());
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : "Could not load the live caller data.",
      );
    } finally {
      setRefreshing(false);
    }
  }, [timeframe, sortBy]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const timer = window.setInterval(() => void loadAll(), 30_000);
    return () => window.clearInterval(timer);
  }, [loadAll]);

  const visibleCallouts = callouts.filter(
    (callout) =>
      !certifiedOnly ||
      callout.caller?.certificationStatus === "certified",
  );

  return (
    <div className="min-h-screen bg-[#060913] text-slate-100">
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-[#080d1a]/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/20 to-cyan-500/20 text-emerald-400">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white sm:text-lg">
                Scanny Solana Caller Feed
              </h1>
              <p className="text-xs text-slate-400">
                Live callouts and caller performance
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-xs font-medium text-cyan-300">
              <Activity className="h-3.5 w-3.5" />
              Live feed
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800/70 px-3 py-1 text-xs font-medium text-slate-300">
              <span className={`h-1.5 w-1.5 rounded-full ${overview?.botStatus.discord.connected ? "bg-emerald-400" : "bg-slate-500"}`} />
              Discord {overview?.botStatus.discord.connected ? "online" : "offline"}
              <span className="mx-0.5 text-slate-600">·</span>
              <span className={`h-1.5 w-1.5 rounded-full ${overview?.botStatus.telegram.connected ? "bg-emerald-400" : "bg-slate-500"}`} />
              Telegram {overview?.botStatus.telegram.connected ? "online" : "offline"}
            </span>
            <button
              onClick={() => void loadAll()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Recent callouts</span><Activity className="h-4 w-4 text-cyan-400" />
            </div>
            <div className="mt-2 font-mono text-xl font-bold text-white">{callouts.length}</div>
            <p className="mt-1 text-xs text-slate-500">Latest tracked events</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Certified callers</span><Award className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-2 font-mono text-xl font-bold text-white">
              {overview?.counts.certifiedCallers ?? 0}
            </div>
            <p className="mt-1 text-xs text-slate-500">Of {overview?.counts.totalCallers ?? 0} tracked</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Awaiting review</span><Users className="h-4 w-4 text-amber-400" />
            </div>
            <div className="mt-2 font-mono text-xl font-bold text-white">
              {overview?.counts.eligibleCallers ?? 0}
            </div>
            <p className="mt-1 text-xs text-slate-500">Caller applications</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Last callout</span><Clock3 className="h-4 w-4 text-violet-400" />
            </div>
            <div className="mt-2 text-sm font-semibold text-white">
              {callouts[0] ? formatTime(callouts[0].calledAt) : "No callouts yet"}
            </div>
            <p className="mt-1 text-xs text-slate-500">Feed refreshes every 30 seconds</p>
          </div>
        </section>

        {loadError && (
          <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            {loadError}
          </div>
        )}

        <nav className="mt-6 flex flex-wrap gap-2 border-b border-slate-800 pb-3">
          {[
            { id: "desk", label: "Live Desk", icon: Activity },
            { id: "feed", label: "Callout Feed", icon: Activity },
            { id: "leaderboard", label: "Caller Leaderboard", icon: Users },
            { id: "admin", label: "Caller Admin", icon: ShieldCheck },
          ].map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as TabId)}
                className={`inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium ${
                  selected
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </button>
            );
          })}
        </nav>

        {activeTab === "desk" && (
          <LiveDesk
            callouts={callouts}
            certifiedOnly={certifiedOnly}
            onCertifiedOnlyChange={setCertifiedOnly}
            onOpenAdmin={() => setActiveTab("admin")}
            lastUpdatedAt={lastUpdatedAt}
            refreshing={refreshing}
          />
        )}

        {activeTab === "feed" && (
          <section className="mt-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <div>
                <h2 className="text-sm font-semibold text-white">Recent caller activity</h2>
                <p className="mt-1 text-xs text-slate-400">
                  Callouts received through the connected bot channels.
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={certifiedOnly}
                  onChange={(event) => setCertifiedOnly(event.target.checked)}
                  className="accent-emerald-500"
                />
                Certified callers only
              </label>
            </div>
            {visibleCallouts.length ? (
              <div className="space-y-3">
                {visibleCallouts.map((callout) => (
                  <CalloutCard key={callout.id} callout={callout} />
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-700 p-10 text-center">
                <TrendingUp className="mx-auto h-6 w-6 text-slate-500" />
                <h3 className="mt-3 text-sm font-semibold text-slate-200">
                  {callouts.length
                    ? "No certified caller activity in the latest results"
                    : "No callouts yet"}
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  New calls and scans will appear here when the bots receive them.
                </p>
              </div>
            )}
          </section>
        )}

        {activeTab === "leaderboard" && (
          <section className="mt-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <div>
                <h2 className="text-sm font-semibold text-white">Caller performance</h2>
                <p className="mt-1 text-xs text-slate-400">
                  Hit rate counts calls whose recorded market-cap peak reaches 1.5× the entry market cap.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(["7d", "30d", "all"] as const).map((value) => (
                  <button
                    key={value}
                    onClick={() => setTimeframe(value)}
                    className={`rounded-md px-3 py-1 text-xs font-medium ${
                      timeframe === value
                        ? "border border-emerald-500/40 bg-emerald-500/20 text-emerald-300"
                        : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                    }`}
                  >
                    {value.toUpperCase()}
                  </button>
                ))}
                <select
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value as SortBy)}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
                >
                  <option value="hitRate">Sort: Hit Rate</option>
                  <option value="calls">Sort: Total Calls</option>
                  <option value="aggregateReturn">Sort: Aggregate Return</option>
                  <option value="avgAth">Sort: Avg ATH</option>
                </select>
              </div>
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/60 uppercase tracking-wider text-slate-400">
                  <tr>
                    {["Rank", "Caller", "Status", `Calls (${timeframe})`, `Hit Rate ≥1.5× (${timeframe})`, "Aggregate Return", "Best ATH", "Review"].map((heading) => (
                      <th key={heading} className="px-4 py-3">{heading}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {leaderboard.map((entry) => (
                    <tr key={entry.caller.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3 font-mono font-bold text-slate-300">#{entry.rank}</td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{entry.caller.displayName}</div>
                        <div className="font-mono text-[11px] text-slate-400">@{entry.caller.username}</div>
                      </td>
                      <td className="px-4 py-3"><StatusBadge status={entry.caller.certificationStatus} /></td>
                      <td className="px-4 py-3 font-mono text-slate-200">{entry.totalCalls}</td>
                      <td className="px-4 py-3 font-mono text-slate-200">{entry.hitRatePct.toFixed(2)}%</td>
                      <td className={`px-4 py-3 font-mono ${entry.aggregateReturnPct >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
                        {entry.aggregateReturnPct > 0 ? "+" : ""}{entry.aggregateReturnPct.toFixed(1)}%
                      </td>
                      <td className="px-4 py-3 font-mono text-cyan-300">{entry.bestAthMultiplier.toFixed(2)}×</td>
                      <td className="px-4 py-3">
                        <button
                          onClick={() => setActiveTab("admin")}
                          className="rounded-md border border-cyan-500/25 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/10"
                        >
                          Open admin
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!leaderboard.length && (
                <p className="p-8 text-center text-xs text-slate-500">No caller activity recorded yet.</p>
              )}
            </div>
          </section>
        )}

        {activeTab === "admin" && <div className="mt-6"><AdminPanel /></div>}
      </main>
    </div>
  );
}
