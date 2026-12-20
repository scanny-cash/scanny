import { useEffect, useState, useCallback } from "react";
import { useDismissScannerEvent } from "@workspace/api-client-react";
import AdminPanel from "./AdminPanel";
import {
  Activity,
  Award,
  Bot,
  Coins,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Split,
  Terminal,
  Users,
  Vault,
} from "lucide-react";
import type {
  CallerPayoutItem,
  DiscordEmbedPayload,
  FeeSplitItem,
  LeaderboardEntry,
  LiveTokenScan,
  OverviewResponse,
  VaultItem,
  VaultPositionItem,
} from "./types";

const QUICK_MINTS = [
  { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { symbol: "POPCAT", mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr" },
  { symbol: "BOME", mint: "ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82" },
  { symbol: "MEW", mint: "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5" },
];

type TabId = "scanner" | "leaderboard" | "vaults" | "treasury" | "admin";
type DismissibleScan = {
  scanId: number;
  callId: number;
  dismissToken: string;
  mint: string;
  symbol: string;
  expiresAt: number;
};

function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "N/A";
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(n / 1_000).toFixed(2)}K`;
  if (abs >= 1) return `$${n.toFixed(2)}`;
  if (abs >= 0.0001) return `$${n.toFixed(6)}`;
  return `$${n.toExponential(3)}`;
}

function fmtSol(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "0.0000 SOL";
  return `${n.toFixed(4)} SOL`;
}

function lamportsToSolStr(lamports: number): string {
  return `${(lamports / 1_000_000_000).toFixed(6)} SOL`;
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    certified:
      "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30",
    eligible: "bg-amber-500/15 text-amber-300 border border-amber-500/30",
    unqualified: "bg-slate-700/40 text-slate-300 border border-slate-600/40",
    revoked: "bg-rose-500/15 text-rose-300 border border-rose-500/30",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium uppercase tracking-wide ${styles[status] ?? styles.unqualified}`}
    >
      {status === "certified" && <ShieldCheck className="h-3 w-3" />}
      {status}
    </span>
  );
}

function DiscordEmbedCard({ embed }: { embed: DiscordEmbedPayload }) {
  const borderHex = `#${embed.color.toString(16).padStart(6, "0")}`;
  return (
    <div
      className="rounded-lg bg-[#2b2d31] p-4 text-sm text-slate-200 shadow-lg border border-slate-800"
      style={{ borderLeft: `4px solid ${borderHex}` }}
    >
      {(embed.title || embed.thumbnailUrl) && (
        <div className="flex items-start justify-between gap-3">
          <div>
            {embed.title && (
              <a
                href={embed.url || undefined}
                target="_blank"
                rel="noreferrer"
                className="text-base font-semibold text-sky-400 hover:underline inline-flex items-center gap-1.5"
              >
                {embed.title}
                {embed.url && <ExternalLink className="h-3.5 w-3.5" />}
              </a>
            )}
          </div>
          {embed.thumbnailUrl && (
            <img
              src={embed.thumbnailUrl}
              alt="Token"
              className="h-12 w-12 rounded-md object-cover border border-slate-700 shrink-0"
            />
          )}
        </div>
      )}
      {embed.description && (
        <p className="whitespace-pre-line break-words text-sm leading-relaxed text-slate-100">
          {embed.description.replace(/\*\*/g, "").replace(/`/g, "")}
        </p>
      )}

      {embed.fields.length > 0 && (
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {embed.fields.map((f, i) => (
            <div
              key={i}
              className={
                f.inline
                  ? "rounded bg-[#1e1f22] p-2.5"
                  : "sm:col-span-2 rounded bg-[#1e1f22] p-2.5"
              }
            >
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                {f.name}
              </div>
              <div className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-200">
                {f.value.replace(/\*\*/g, "")}
              </div>
            </div>
          ))}
        </div>
      )}

      {(embed.footerText || embed.timestamp) && (
        <div className="mt-3 flex items-center justify-between border-t border-slate-700/60 pt-2 text-[11px] text-slate-400">
          <span>{embed.footerText}</span>
          <span>
            {embed.timestamp
              ? new Date(embed.timestamp).toLocaleTimeString()
              : ""}
          </span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>("scanner");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [timeframe, setTimeframe] = useState<"7d" | "30d" | "all">("30d");
  const [sortBy, setSortBy] = useState<
    "hitRate" | "aggregateReturn" | "avgAth" | "calls"
  >("hitRate");

  const [vaults, setVaults] = useState<VaultItem[]>([]);
  const [positions, setPositions] = useState<VaultPositionItem[]>([]);
  const [splits, setSplits] = useState<FeeSplitItem[]>([]);
  const [payouts, setPayouts] = useState<CallerPayoutItem[]>([]);

  // Scanner & Discord Simulator state
  const [mintInput, setMintInput] = useState(QUICK_MINTS[0]!.mint);
  const [selectedCallerId, setSelectedCallerId] = useState<number>(1);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [lastScan, setLastScan] = useState<LiveTokenScan | null>(null);
  const [lastEmbed, setLastEmbed] = useState<DiscordEmbedPayload | null>(null);
  const [dismissibleScans, setDismissibleScans] = useState<DismissibleScan[]>([]);
  const [dismissNow, setDismissNow] = useState(Date.now());
  const [dismissingScanId, setDismissingScanId] = useState<number | null>(null);
  const [botCommandInput, setBotCommandInput] = useState("/lb 30d");
  const [botReplyText, setBotReplyText] = useState<string | null>(null);

  // Treasury fee split form
  const [feeSourceLabel, setFeeSourceLabel] = useState(
    "Pump.fun Creator Fee Batch (Simulated)",
  );
  const [feeAmountSol, setFeeAmountSol] = useState("15");
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const dismissScanMutation = useDismissScannerEvent();

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [ovRes, lbRes, vRes, tRes] = await Promise.all([
        fetch("/api/overview"),
        fetch(
          `/api/callers/leaderboard?timeframe=${timeframe}&sortBy=${sortBy}`,
        ),
        fetch("/api/vaults"),
        fetch("/api/treasury"),
      ]);
      if (ovRes.ok) setOverview(await ovRes.json());
      if (lbRes.ok) {
        const lbJson = await lbRes.json();
        setLeaderboard(lbJson.entries ?? []);
        if (lbJson.entries?.length && !selectedCallerId) {
          setSelectedCallerId(lbJson.entries[0].caller.id);
        }
      }
      if (vRes.ok) {
        const vJson = await vRes.json();
        setVaults(vJson.vaults ?? []);
        setPositions(vJson.positions ?? []);
      }
      if (tRes.ok) {
        const tJson = await tRes.json();
        setSplits(tJson.splits ?? []);
        setPayouts(tJson.payouts ?? []);
      }
    } finally {
      setRefreshing(false);
    }
  }, [timeframe, sortBy, selectedCallerId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (dismissibleScans.length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setDismissNow(now);
      setDismissibleScans((current) =>
        current.filter((scan) => scan.expiresAt > now),
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [dismissibleScans.length]);

  function rememberDismissibleScan(
    scan: LiveTokenScan,
    callId: number,
    scanId: number,
    dismissToken: string,
    expiresAt: number | null,
  ) {
    setDismissibleScans((current) => [
      {
        scanId,
        callId,
        dismissToken,
        mint: scan.mint,
        symbol: scan.symbol,
        expiresAt: expiresAt ?? Date.now() + 15_000,
      },
      ...current.filter((item) => item.scanId !== scanId),
    ]);
  }

  async function handleLiveScan() {
    setScanLoading(true);
    setScanError(null);
    setBotReplyText(null);
    try {
      const res = await fetch("/api/scanner/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mint: mintInput.trim(),
          callerId: selectedCallerId,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Scan failed");
      setLastScan(json.scan);
      setLastEmbed(json.embed);
      if (
        typeof json.callId === "number" &&
        typeof json.scanHistoryId === "number" &&
        typeof json.dismissToken === "string"
      ) {
        rememberDismissibleScan(
          json.scan,
          json.callId,
          json.scanHistoryId,
          json.dismissToken,
          typeof json.dismissibleUntil === "number"
            ? json.dismissibleUntil
            : null,
        );
      }
      setActionMsg(
        `Scan recorded for $${json.scan.symbol}. You can undo it for 15 seconds.`,
      );
      await loadAll();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setScanLoading(false);
    }
  }

  async function handleDiscordSimulate(cmdOverride?: string) {
    const input = (cmdOverride ?? botCommandInput).trim();
    if (!input) return;
    setScanLoading(true);
    setScanError(null);
    try {
      const res = await fetch("/api/discord/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input, callerId: selectedCallerId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Command failed");
      if (json.scan) setLastScan(json.scan);
      if (json.embed) setLastEmbed(json.embed);
      setBotReplyText(json.content ?? null);
      if (
        json.scan &&
        typeof json.data?.callId === "number" &&
        typeof json.data?.scanId === "number" &&
        typeof json.dismissToken === "string"
      ) {
        rememberDismissibleScan(
          json.scan,
          json.data.callId,
          json.data.scanId,
          json.dismissToken,
          typeof json.dismissibleUntil === "number"
            ? json.dismissibleUntil
            : null,
        );
        setActionMsg(
          `Scan recorded for $${json.scan.symbol}. You can undo it for 15 seconds.`,
        );
        await loadAll();
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Command failed");
    } finally {
      setScanLoading(false);
    }
  }

  async function handleDismissScan(scan: DismissibleScan) {
    setDismissingScanId(scan.scanId);
    setScanError(null);
    try {
      await dismissScanMutation.mutateAsync({
        scanId: scan.scanId,
        data: {
          callId: scan.callId,
          dismissToken: scan.dismissToken,
        },
      });
      setDismissibleScans((current) =>
        current.filter((item) => item.scanId !== scan.scanId),
      );
      setActionMsg("Scan removed from caller history.");
      await loadAll();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Dismissal failed");
    } finally {
      setDismissingScanId(null);
    }
  }

  async function handleClosePosition(positionId: number, exitMultiplier: number) {
    setActionMsg(null);
    const res = await fetch(`/api/vaults/positions/${positionId}/close`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exitMultiplier }),
    });
    const json = await res.json();
    if (!res.ok) {
      setActionMsg(`Error: ${json.error}`);
      return;
    }
    const netSol = (json.settlement.realizedNetProfitLamports / 1e9).toFixed(4);
    const payoutSol = (json.settlement.callerPayoutLamports / 1e9).toFixed(4);
    setActionMsg(
      `Closed position #${positionId} at ${exitMultiplier}x — Realized Net Profit: ${netSol} SOL | 25% Caller Payout: ${payoutSol} SOL.`,
    );
    await loadAll();
  }

  async function handleFeeSplit(e: React.FormEvent) {
    e.preventDefault();
    setActionMsg(null);
    const res = await fetch("/api/treasury/fee-split", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceLabel: feeSourceLabel,
        amountSol: Number(feeAmountSol),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setActionMsg(`Error: ${json.error}`);
      return;
    }
    setActionMsg(
      `Added ${lamportsToSolStr(json.split.perVaultLamports)} SOL to the single Solana vault.`,
    );
    await loadAll();
  }

  return (
    <div className="min-h-screen bg-[#060913] text-slate-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-[#080d1a]/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/20 border border-emerald-500/30 text-emerald-400">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white sm:text-lg">
                Solana Memecoin Scanner & Vault Terminal
              </h1>
              <p className="text-xs text-slate-400">
                Live Scanner • Certified Caller 25% Profit Share • Single-Vault Treasury
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-xs font-medium text-cyan-300">
              <Activity className="h-3.5 w-3.5" />
              Live Scans / Single Solana Vault
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800/70 px-3 py-1 text-xs font-medium text-slate-300">
              <Terminal className="h-3.5 w-3.5 text-emerald-400" />
              {overview
                ? `Discord: ${overview.botStatus.discord.connected ? overview.botStatus.discord.botTag : "Offline"} · Telegram: ${overview.botStatus.telegram.connected ? overview.botStatus.telegram.botTag : "Offline"}`
                : "Bots: Checking status"}
            </span>
            <button
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {/* Global KPI Strip */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Vault Available SOL</span>
              <Vault className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-2 font-mono text-xl font-bold text-white">
              {fmtSol(overview?.treasury.totals.totalVaultBalanceSol)}
            </div>
            <div className="mt-1 text-xs text-slate-400">
              Allocated: {fmtSol(overview?.treasury.totals.totalAllocatedSol)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Pump.fun Fees Allocated</span>
              <Split className="h-4 w-4 text-violet-400" />
            </div>
            <div className="mt-2 font-mono text-xl font-bold text-white">
              {fmtSol(overview?.treasury.totals.totalDepositedSol)}
            </div>
            <div className="mt-1 text-xs text-slate-400">
              Single vault • {overview?.treasury.totals.undistributedRemainderLamports ?? 0} lamports carry
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>25% Caller Payouts</span>
              <Coins className="h-4 w-4 text-amber-400" />
            </div>
            <div className="mt-2 font-mono text-xl font-bold text-emerald-400">
              {fmtSol(overview?.treasury.totals.totalCallerPayoutsSol)}
            </div>
            <div className="mt-1 text-xs text-slate-400">
              Vault Realized PnL: {fmtSol(overview?.treasury.totals.totalRealizedPnlSol)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Certified Callers</span>
              <Award className="h-4 w-4 text-cyan-400" />
            </div>
            <div className="mt-2 font-mono text-xl font-bold text-white">
              {overview?.counts.certifiedCallers ?? 0}
              <span className="ml-1.5 text-xs font-normal text-slate-400">
                / {overview?.counts.totalCallers ?? 0} tracked
              </span>
            </div>
            <div className="mt-1 text-xs text-amber-300">
              {overview?.counts.eligibleCallers ?? 0} awaiting manual approval
            </div>
          </div>
        </section>

        {actionMsg && (
          <div className="mt-4 flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
            <span>{actionMsg}</span>
            <button
              onClick={() => setActionMsg(null)}
              className="text-xs text-emerald-300 hover:underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Navigation Tabs */}
        <nav className="mt-6 flex flex-wrap gap-2 border-b border-slate-800 pb-3">
          {[
            { id: "scanner", label: "Live Scanner & Discord Bot", icon: Search },
            { id: "leaderboard", label: "Leaderboards & Certification", icon: Users },
            { id: "vaults", label: "Solana Vault & Positions", icon: Vault },
            { id: "treasury", label: "Pump.fun Fees & Payouts", icon: Split },
            { id: "admin", label: "Caller Admin", icon: ShieldCheck },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                data-testid={`tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id as TabId)}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition ${
                  active
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/40"
                    : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 border border-transparent"
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* TAB 1: LIVE SCANNER & DISCORD SIMULATOR */}
        {activeTab === "scanner" && (
          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                  Live Solana Memecoin Scanner
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Queries DexScreener, RugCheck, Solana Mainnet RPC, and Solana Tracker for market data, holder ages, Pump.fun curve status, and wallet-risk metrics.
                </p>

                <div className="mt-4 flex flex-wrap gap-1.5">
                  {QUICK_MINTS.map((q) => (
                    <button
                      key={q.symbol}
                      onClick={() => setMintInput(q.mint)}
                      className={`rounded-md px-2.5 py-1 text-xs font-mono transition ${
                        mintInput === q.mint
                          ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                          : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                      }`}
                    >
                      ${q.symbol}
                    </button>
                  ))}
                </div>

                <label className="mt-4 block text-xs font-medium text-slate-400">
                  Solana Token Mint Address (CA)
                </label>
                <input
                  value={mintInput}
                  onChange={(e) => setMintInput(e.target.value)}
                  placeholder="Paste Solana mint address..."
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-emerald-500 focus:outline-none"
                />

                <label className="mt-3 block text-xs font-medium text-slate-400">
                  Caller for scan tracking
                </label>
                <select
                  value={selectedCallerId}
                  onChange={(e) => setSelectedCallerId(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  {leaderboard.map((e) => (
                    <option key={e.caller.id} value={e.caller.id}>
                      @{e.caller.username} ({e.caller.certificationStatus.toUpperCase()})
                    </option>
                  ))}
                </select>

                <div className="mt-4">
                  <button
                    data-testid="button-live-scan"
                    disabled={scanLoading}
                    onClick={() => void handleLiveScan()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition"
                  >
                    <Search className="h-3.5 w-3.5" />
                    {scanLoading ? "Scanning live..." : "Live Scan (counts as a call)"}
                  </button>
                </div>

                {scanError && (
                  <div
                    data-testid="status-scan-error"
                    className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300"
                  >
                    {scanError}
                  </div>
                )}

                {dismissibleScans.length > 0 && (
                  <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                    <h3 className="text-xs font-semibold text-amber-200">
                      Recent scans
                    </h3>
                    <p className="mt-1 text-[11px] text-slate-400">
                      Undo a scan within 15 seconds to remove it from caller history.
                    </p>
                    <div className="mt-2 space-y-2">
                      {dismissibleScans.map((scan) => {
                        const secondsLeft = Math.max(
                          0,
                          Math.ceil((scan.expiresAt - dismissNow) / 1000),
                        );
                        return (
                          <div
                            key={scan.scanId}
                            className="flex items-center justify-between gap-2 rounded-md bg-slate-950/70 px-2.5 py-2"
                          >
                            <span className="truncate font-mono text-xs text-slate-200">
                              ${scan.symbol} · {secondsLeft}s
                            </span>
                            <button
                              data-testid={`button-dismiss-scan-${scan.scanId}`}
                              aria-label={`Remove ${scan.symbol} scan`}
                              title="Remove scan"
                              disabled={dismissingScanId === scan.scanId}
                              onClick={() => void handleDismissScan(scan)}
                              className="shrink-0 rounded-md border border-amber-500/40 px-2.5 py-1 text-sm text-amber-200 hover:bg-amber-500/10 disabled:opacity-50"
                            >
                              {dismissingScanId === scan.scanId
                                ? "…"
                                : "❌"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Discord Command Simulator */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                  Discord Slash Command Simulator
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Test bot commands or paste a raw CA just like in a Discord alpha channel.
                </p>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {[
                    "/lb 30d",
                    "/vaults",
                    "/treasury",
                    "/profile sol_sniper",
                    "/help",
                  ].map((cmd) => (
                    <button
                      key={cmd}
                      onClick={() => {
                        setBotCommandInput(cmd);
                        void handleDiscordSimulate(cmd);
                      }}
                      className="rounded bg-slate-800 px-2.5 py-1 font-mono text-xs text-slate-200 hover:bg-slate-700"
                    >
                      {cmd}
                    </button>
                  ))}
                </div>

                <div className="mt-3 flex gap-2">
                  <input
                    value={botCommandInput}
                    onChange={(e) => setBotCommandInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleDiscordSimulate();
                    }}
                    placeholder="/scan <mint>, /holders <mint>, /lb, /vaults..."
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    disabled={scanLoading}
                    onClick={() => void handleDiscordSimulate()}
                    className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700"
                  >
                    Run
                  </button>
                </div>
              </div>
            </div>

            {/* Right Panel: Live Embed & Risk Breakdown */}
            <div className="space-y-4 lg:col-span-7">
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                    Discord Bot Output Preview
                  </h2>
                  {lastScan && (
                    <span className="text-xs font-mono text-slate-400">
                      Sources: {lastScan.dataSources.join(" + ")}
                    </span>
                  )}
                </div>

                <div className="mt-4">
                  {botReplyText && (
                    <p className="mb-1 px-1 text-sm font-semibold text-slate-100">
                      {botReplyText.replace(/\*\*/g, "")}
                    </p>
                  )}
                  {lastEmbed ? (
                    <DiscordEmbedCard embed={lastEmbed} />
                  ) : (
                    <div className="rounded-lg border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">
                      Click <span className="text-emerald-400 font-semibold">Live Scan</span> or enter a scan command on the left to inspect live Solana analytics and the Discord scan embed.
                    </div>
                  )}
                </div>

                {lastScan && (
                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-lg bg-slate-950/80 p-3 border border-slate-800">
                      <div className="text-[11px] text-slate-400">Price</div>
                      <div className="mt-1 font-mono text-sm font-semibold text-white">
                        {fmtUsd(lastScan.priceUsd)}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/80 p-3 border border-slate-800">
                      <div className="text-[11px] text-slate-400">Market Cap</div>
                      <div className="mt-1 font-mono text-sm font-semibold text-white">
                        {fmtUsd(lastScan.marketCapUsd)}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/80 p-3 border border-slate-800">
                      <div className="text-[11px] text-slate-400">Liquidity</div>
                      <div className="mt-1 font-mono text-sm font-semibold text-white">
                        {fmtUsd(lastScan.liquidityUsd)}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950/80 p-3 border border-slate-800">
                      <div className="text-[11px] text-slate-400">Risk Level</div>
                      <div className="mt-1 font-mono text-sm font-semibold uppercase text-amber-300 inline-flex items-center gap-1">
                        <ShieldAlert className="h-3.5 w-3.5" />
                        {lastScan.riskLevel}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: LEADERBOARD & CERTIFICATION */}
        {activeTab === "leaderboard" && (
          <div className="mt-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Caller Performance Leaderboard & Certification Gate
                </h2>
                <p className="text-xs text-slate-400">
                  Qualification uses ≥10 all-time calls and a ≥60% net-positive rate before manual admin review. The 7d/30d/all filters only change leaderboard performance stats.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(["7d", "30d", "all"] as const).map((tf) => (
                  <button
                    key={tf}
                    onClick={() => setTimeframe(tf)}
                    className={`rounded-md px-3 py-1 text-xs font-medium ${
                      timeframe === tf
                        ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                        : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                    }`}
                  >
                    {tf.toUpperCase()}
                  </button>
                ))}
                <select
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(
                      e.target.value as
                        | "hitRate"
                        | "aggregateReturn"
                        | "avgAth"
                        | "calls",
                    )
                  }
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
                >
                  <option value="hitRate">Sort: Range Hit Rate</option>
                  <option value="aggregateReturn">Sort: Aggregate Return</option>
                  <option value="avgAth">Sort: Avg ATH</option>
                  <option value="calls">Sort: Total Calls</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3">Rank</th>
                    <th className="px-4 py-3">Caller</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">All-Time Calls</th>
                    <th className="px-4 py-3">All-Time Hit Rate</th>
                    <th className="px-4 py-3">Aggregate Return</th>
                    <th className="px-4 py-3">Best ATH</th>
                    <th className="px-4 py-3">Manual Review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {leaderboard.map((entry) => {
                    const c = entry.certification;
                    return (
                      <tr key={entry.caller.id} className="hover:bg-slate-800/30">
                        <td className="px-4 py-3 font-mono font-bold text-slate-300">
                          #{entry.rank}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-white">
                            {entry.caller.displayName}
                          </div>
                          <div className="font-mono text-[11px] text-slate-400">
                            @{entry.caller.username}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={entry.caller.certificationStatus} />
                        </td>
                        <td className="px-4 py-3 font-mono">
                          <span
                            className={
                              c.meetsCallCount ? "text-emerald-400" : "text-slate-300"
                            }
                          >
                            {c.totalCallsCount} / 10
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono">
                          <span
                            className={
                              c.meetsHitRate ? "text-emerald-400" : "text-rose-400"
                            }
                          >
                            {c.hitRatePct.toFixed(1)}%
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono">
                          <span
                            className={
                              entry.aggregateReturnPct > 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }
                          >
                            {entry.aggregateReturnPct > 0 ? "+" : ""}
                            {entry.aggregateReturnPct.toFixed(1)}%
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-cyan-300">
                          {entry.bestAthMultiplier.toFixed(2)}x
                        </td>
                        <td className="px-4 py-3">
                          <button
                            data-testid={`button-open-caller-admin-${entry.caller.id}`}
                            onClick={() => setActiveTab("admin")}
                            className="rounded-md border border-cyan-500/25 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/10"
                          >
                            Open Caller Admin
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: SINGLE SOLANA VAULT & POSITIONS */}
        {activeTab === "vaults" && (
          <div className="mt-6 space-y-6">
            <div className="grid grid-cols-1 gap-4">
              {vaults.map((v) => (
                <div
                  key={v.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/60 p-5"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-bold text-white">{v.name}</h3>
                    <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-mono text-emerald-300">
                      Single SOL Vault
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-400 truncate">
                    {v.walletAddress}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">{v.strategy}</p>

                  <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800 pt-3 text-xs">
                    <div>
                      <div className="text-slate-400">Available</div>
                      <div className="font-mono font-bold text-white">
                        {fmtSol(v.balanceSol)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">In Positions</div>
                      <div className="font-mono font-bold text-cyan-300">
                        {fmtSol(v.allocatedSol)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Realized PnL</div>
                      <div
                        className={`font-mono font-bold ${
                          v.realizedPnlSol >= 0
                            ? "text-emerald-400"
                            : "text-rose-400"
                        }`}
                      >
                        {fmtSol(v.realizedPnlSol)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">25% Payouts</div>
                      <div className="font-mono font-bold text-amber-300">
                        {fmtSol(v.totalCallerPayoutsSol)}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-x-auto">
              <div className="border-b border-slate-800 px-5 py-3.5">
                <h2 className="text-sm font-semibold text-white">
                  Simulated Vault Positions & Realized 25% Caller Profit Share
                </h2>
                <p className="text-xs text-slate-400">
                  Close any open position at a simulated exit multiplier to calculate realized net profit after allocated trading fees and settle the 25% caller share.
                </p>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3">Vault</th>
                    <th className="px-4 py-3">Token</th>
                    <th className="px-4 py-3">Caller</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Cost + Fees</th>
                    <th className="px-4 py-3">Realized Net Profit</th>
                    <th className="px-4 py-3">25% Caller Payout</th>
                    <th className="px-4 py-3">Simulate Close</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {positions.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3 font-medium text-white">
                        {p.vaultName}
                      </td>
                      <td className="px-4 py-3 font-mono text-cyan-300">
                        ${p.symbol}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">
                        @{p.callerUsername}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] uppercase font-medium ${
                            p.status === "open"
                              ? "bg-cyan-500/15 text-cyan-300"
                              : "bg-slate-700/60 text-slate-300"
                          }`}
                        >
                          {p.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">
                        {fmtSol(p.costBasisSol + p.entryFeeSol)}
                      </td>
                      <td className="px-4 py-3 font-mono">
                        {p.realizedNetProfitSol === null ? (
                          <span className="text-slate-500">Open (0 payout)</span>
                        ) : (
                          <span
                            className={
                              p.realizedNetProfitSol > 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }
                          >
                            {fmtSol(p.realizedNetProfitSol)}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-amber-300">
                        {fmtSol(p.callerPayoutSol)}
                      </td>
                      <td className="px-4 py-3">
                        {p.status === "open" ? (
                          <div className="flex gap-1.5">
                            <button
                              onClick={() => void handleClosePosition(p.id, 2.0)}
                              className="rounded bg-emerald-500/20 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/30"
                            >
                              Close 2.0x
                            </button>
                            <button
                              onClick={() => void handleClosePosition(p.id, 0.7)}
                              className="rounded bg-rose-500/20 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/30"
                            >
                              Close 0.7x
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-500">Settled</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: PUMP.FUN TREASURY & FEE ALLOCATION */}
        {activeTab === "treasury" && (
          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                  Pump.fun Fee Collector Wallet
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  All creator fees from the Pump.fun collector are allocated to this single Solana vault in exact integer lamports.
                </p>
                <div className="mt-3 rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-emerald-300 break-all">
                  {overview?.treasury.config.feeCollectorWallet}
                </div>

                <form onSubmit={handleFeeSplit} className="mt-4 space-y-3">
                  <div>
                    <label className="block text-xs text-slate-400">
                      Fee Batch Label
                    </label>
                    <input
                      value={feeSourceLabel}
                      onChange={(e) => setFeeSourceLabel(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400">
                      Incoming Fee Amount (SOL)
                    </label>
                    <input
                      type="number"
                      step="0.000001"
                      min="0.000001"
                      value={feeAmountSol}
                      onChange={(e) => setFeeAmountSol(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-400 transition"
                  >
                    Allocate Fees to One Vault
                  </button>
                </form>
              </div>
            </div>

            <div className="space-y-6 lg:col-span-7">
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-x-auto">
                <div className="border-b border-slate-800 px-5 py-3">
                  <h3 className="text-sm font-semibold text-white">
                    Single-Vault Fee Allocation Ledger
                  </h3>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">Batch</th>
                      <th className="px-4 py-2.5">Gross In</th>
                      <th className="px-4 py-2.5">Per Vault</th>
                      <th className="px-4 py-2.5">Carry Rem.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {splits.map((s) => (
                      <tr key={s.id}>
                        <td className="px-4 py-2.5 text-slate-200">
                          {s.sourceLabel}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-white">
                          {lamportsToSolStr(s.grossAmountLamports)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-emerald-400">
                          {lamportsToSolStr(s.perVaultLamports)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-400">
                          {s.carryOutRemainderLamports} lamports
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-x-auto">
                <div className="border-b border-slate-800 px-5 py-3">
                  <h3 className="text-sm font-semibold text-white">
                    25% Realized Net-Profit Caller Payout Ledger
                  </h3>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">Caller</th>
                      <th className="px-4 py-2.5">Vault</th>
                      <th className="px-4 py-2.5">Realized Net Profit</th>
                      <th className="px-4 py-2.5">25% Payout</th>
                      <th className="px-4 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {payouts.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-2.5 font-mono text-white">
                          @{p.callerUsername}
                        </td>
                        <td className="px-4 py-2.5 text-slate-300">
                          {p.vaultName}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-emerald-400">
                          {fmtSol(p.realizedNetProfitSol)}
                        </td>
                        <td className="px-4 py-2.5 font-mono font-bold text-amber-300">
                          {fmtSol(p.payoutSol)}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                            {p.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
        {activeTab === "admin" && <AdminPanel />}
      </main>
    </div>
  );
}
