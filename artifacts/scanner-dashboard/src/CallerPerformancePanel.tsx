import { useState } from "react";
import {
  getGetAdminCallerPerformanceQueryKey, useGetAdminCallerPerformance,
  type CallerPerformance,
} from "@workspace/api-client-react";
import { RefreshCw, Search } from "lucide-react";

const standing = {
  monetized: ["Active", "text-scanny-accent"],
  recovering: ["Recovering", "text-scanny-amber"],
  suspended: ["Suspended", "text-scanny-rose"],
  paper: ["Paper", "text-scanny-cyan"],
  unavailable: ["Unverified", "text-scanny-muted"],
} as const;

function Pnl({ value }: { value: string | null }) {
  if (value === null) return <span className="text-scanny-muted">—</span>;
  const n = BigInt(value);
  const color = n > 0n ? "text-scanny-accent" : n < 0n ? "text-scanny-rose" : "text-scanny-text";
  const sign = n > 0n ? "+" : n < 0n ? "−" : "";
  const digits = (n < 0n ? -n : n).toString().padStart(10, "0");
  const full = sign + digits.slice(0, -9) + "." + digits.slice(-9);
  const magnitude = Math.abs(Number(n) / 1e9);
  return <span className={`font-mono ${color}`} title={full + " SOL"}>
    {sign}{magnitude > 0 && magnitude < 0.0001 ? "<0.0001" : magnitude.toFixed(4)}
  </span>;
}

function rate(wins: number, total: number) {
  return total ? `${(100 * wins / total).toFixed(1)}%` : "—";
}

const fields = ["Caller", "Standing", "Calls", "Hit rate", "Open", "Closed", "Win rate", "Open est.", "Realized"];
function CallerRow({ caller }: { caller: CallerPerformance }) {
  const { trades, status, points } = caller;
  const [label, tone] = standing[status];
  const values = [
    <div className="min-w-0" key="name">
      <p className="truncate font-semibold">{caller.displayName || caller.username}</p>
      <p className="truncate text-xs text-scanny-muted">@{caller.username} · {caller.groups} {caller.groups === 1 ? "group" : "groups"}</p>
    </div>,
    <div key="standing" className={tone}>{label}
      {points !== null && <p className="font-mono text-xs text-scanny-muted">{points.toLocaleString("en-US", { maximumFractionDigits: 9 })} pts</p>}
    </div>,
    caller.calls, rate(caller.hits, caller.calls), trades?.open ?? "—", trades?.closed ?? "—",
    trades ? rate(trades.wins, trades.closed) : "—",
    <Pnl key="estimate" value={trades?.estimatedLamports ?? null} />,
    <Pnl key="realized" value={trades?.closed ? trades.realizedLamports : null} />,
  ];
  return (
    <tr className="grid grid-cols-12 gap-x-2 gap-y-4 border-t border-scanny-border px-4 py-4 text-xs tabular-nums hover:bg-scanny-surface-raised/40 sm:text-sm lg:table-row">
      {values.map((value, i) => (
        <td key={fields[i]} className={`min-w-0 lg:px-3 lg:py-4 ${i === 0 ? "col-span-7 text-left lg:max-w-52 lg:pl-5" : i === 1 ? "col-span-5 text-right lg:text-left" : i >= 6 ? "col-span-4 text-right" : "col-span-3 text-right"} ${i === 8 ? "font-semibold lg:pr-5" : ""}`}>
          {i > 1 && <span className="mb-1 block text-[11px] text-scanny-muted lg:hidden">{fields[i]}</span>}
          {value}
        </td>
      ))}
    </tr>
  );
}

export default function CallerPerformancePanel() {
  const [search, setSearch] = useState("");
  const [activeOnly, setActiveOnly] = useState(false);
  const [sort, setSort] = useState("best");
  const query = useGetAdminCallerPerformance({ query: {
    queryKey: getGetAdminCallerPerformanceQueryKey(), retry: false, refetchInterval: 30_000, gcTime: 0,
  } });
  const data = query.isError ? undefined : query.data;
  const callers = data?.callers ?? [];
  const needle = search.trim().replace(/^@/, "").toLowerCase();
  const visible = callers.filter(c => (!activeOnly || c.status === "monetized") &&
    [c.username, c.displayName].some(name => name.toLowerCase().includes(needle)));
  visible.sort((a, b) => {
    if (sort === "calls") return b.calls - a.calls;
    if (!a.trades?.closed || !b.trades?.closed) {
      return Number(!!b.trades?.closed) - Number(!!a.trades?.closed) || b.calls - a.calls;
    }
    const diff = BigInt(b.trades.realizedLamports) - BigInt(a.trades.realizedLamports);
    return Number(diff) * (sort === "worst" ? -1 : 1);
  });
  const totals = visible.reduce((s, { trades: t }) => {
    if (t) {
      s.open += t.open;
      s.pending += t.pending;
      s.closed += t.closed;
      s.realized += BigInt(t.realizedLamports);
    }
    return s;
  }, { open: 0, pending: 0, closed: 0, realized: 0n });
  const control = "min-h-10 rounded-lg border border-scanny-border-strong bg-scanny-surface-muted px-3 text-xs text-scanny-text";
  return (
    <section className="scanny-panel mt-5 overflow-hidden rounded-2xl" aria-label="Caller performance">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-6">
        <div>
          <h2 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">Monetized callers</h2>
          <p className="mt-1 text-xs leading-5 text-scanny-muted">All-time results across currently certified groups. Trade P&amp;L in SOL, before reward splits.</p>
        </div>
        <div className="flex items-center gap-3">
          {data && <span className="text-xs text-scanny-muted">Updated {new Date(data.checkedAt).toLocaleTimeString()} · every 30s</span>}
          <button className="scanny-btn min-h-10" disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>
      {!data ? <p role="status" className="p-6 text-sm text-scanny-muted">
        {query.isError ? "Caller stats unavailable. Check your team session and refresh." : "Loading caller stats…"}
      </p> : !callers.length ? <p className="p-6 text-sm text-scanny-muted">No callers are currently certified.</p> : <>
        {!data.tradesAvailable && <p role="alert" className="bg-scanny-amber/10 px-5 py-3 text-xs text-scanny-amber">Trade data unavailable. Call stats and reward standings are shown separately.</p>}
        <dl className="grid grid-cols-2 gap-4 border-y border-scanny-border bg-scanny-surface-muted/60 px-4 py-5 sm:grid-cols-4 sm:px-6">
          {[
            ["Active callers", `${visible.filter(c => c.status === "monetized").length} / ${visible.length}`],
            ["Open trades", data.tradesAvailable ? totals.open : "—"],
            ["Closed trades", data.tradesAvailable ? totals.closed : "—"],
            ["Realized · SOL", <Pnl key="total" value={totals.closed ? String(totals.realized) : null} />],
          ].map(([title, value]) => <div key={String(title)}>
            <dt className="scanny-label">{title}</dt>
            <dd className="mt-2 font-mono text-xl font-semibold sm:text-2xl">{value}</dd>
          </div>)}
        </dl>
        <div className="flex flex-wrap items-center gap-3 p-4 sm:px-6">
          <label className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-3 h-4 w-4 text-scanny-muted" />
            <input type="search" aria-label="Find caller" placeholder="Find caller" value={search} onChange={e => setSearch(e.target.value)} className={`${control} w-full pl-9`} />
          </label>
          <label className="flex min-h-10 items-center gap-2 text-xs text-scanny-muted"><input type="checkbox" className="accent-scanny-accent" checked={activeOnly} onChange={e => setActiveOnly(e.target.checked)} />Active only</label>
          <select aria-label="Sort callers" value={sort} onChange={e => setSort(e.target.value)} className={`${control} ml-auto`}>
            <option value="best">Highest P&amp;L</option>
            <option value="worst">Lowest P&amp;L</option>
            <option value="calls">Most calls</option>
          </select>
        </div>
        {visible.length ? <table className="block w-full lg:table">
          <thead className="sr-only lg:not-sr-only lg:table-header-group">
            <tr className="bg-scanny-surface-muted/70">
              {fields.map((field, i) => <th scope="col" key={field} className={`whitespace-nowrap px-3 py-3 text-xs font-medium text-scanny-muted first:pl-5 last:pr-5 ${i < 2 ? "text-left" : "text-right"}`}>{field}</th>)}
            </tr>
          </thead>
          <tbody className="block lg:table-row-group">{visible.map(c => <CallerRow caller={c} key={c.callerId} />)}</tbody>
        </table> : <p className="p-6 text-center text-sm text-scanny-muted">No callers match your filters.</p>}
        <div className="space-y-1 border-t border-scanny-border p-4 text-xs leading-5 text-scanny-muted sm:px-6">
          {totals.pending > 0 && <p className="text-scanny-amber">{totals.pending} pending or uncertain trades excluded.</p>}
          <p>Hit rate counts calls that reached 1.5× within 24 hours. Win rate counts profitable closed trades. Realized P&amp;L includes fees on completed trades.</p>
          <p>Open estimates use sell quotes up to 90 seconds old, before exit fees. A dash means no result or no fresh quote. Unverified means the reward ledger could not confirm standing.</p>
        </div>
      </>}
    </section>
  );
}
