import { useCallback, useEffect, useState } from "react";
import { Check, Globe2, LoaderCircle, Plus, Server, Trash2, Users } from "lucide-react";

interface GuildEntry {
  id: string;
  name: string;
  iconUrl: string | null;
  memberCount: number | null;
  hasBot: boolean;
}

interface GuildsResponse {
  role: "team" | "owner" | "viewer";
  canManageAll: boolean;
  owned: GuildEntry[];
  joined: GuildEntry[];
}

interface EntryRow {
  caller: { displayName: string; username: string; certificationStatus: string };
  totalCalls: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  bestAthMultiplier: number;
}

interface Summary {
  calls: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  bestAth: number;
  callers: number;
}

function summarize(entries: EntryRow[]): Summary {
  const calls = entries.reduce((total, entry) => total + entry.totalCalls, 0);
  const callers = entries.length;
  const hitRatePct = callers
    ? entries.reduce((total, entry) => total + entry.hitRatePct, 0) / callers
    : 0;
  const aggregateReturnPct = entries.reduce(
    (total, entry) => total + entry.aggregateReturnPct,
    0,
  );
  const bestAth = entries.reduce(
    (best, entry) => Math.max(best, entry.bestAthMultiplier),
    0,
  );
  return { calls, hitRatePct, aggregateReturnPct, bestAth, callers };
}

function SummaryRow({ label, summary }: { label: string; summary: Summary }) {
  return (
    <div className="scanny-panel rounded-xl p-4">
      <p className="text-[10px] uppercase tracking-[0.18em] text-scanny-faint">{label}</p>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <p className="text-xs text-scanny-muted">Callers</p>
          <p className="font-mono text-lg font-bold text-scanny-text">{summary.callers}</p>
        </div>
        <div>
          <p className="text-xs text-scanny-muted">Calls</p>
          <p className="font-mono text-lg font-bold text-scanny-text">{summary.calls}</p>
        </div>
        <div>
          <p className="text-xs text-scanny-muted">Hit rate ≥1.5×</p>
          <p className="font-mono text-lg font-bold text-scanny-accent">
            {summary.hitRatePct.toFixed(1)}%
          </p>
        </div>
        <div>
          <p className="text-xs text-scanny-muted">Best ATH</p>
          <p className="font-mono text-lg font-bold text-scanny-cyan">
            {summary.bestAth.toFixed(2)}×
          </p>
        </div>
      </div>
    </div>
  );
}

function GuildRow({
  guild,
  owned,
  selected,
  onSelect,
  onUninstall,
  onInstall,
  busy,
}: {
  guild: GuildEntry;
  owned: boolean;
  selected: boolean;
  onSelect: () => void;
  onUninstall?: () => void;
  onInstall?: () => void;
  busy: boolean;
}) {
  return (
    <li
      className={`scanny-panel flex items-center gap-3 rounded-xl px-4 py-3 ${
        selected ? "border-scanny-accent/40" : ""
      }`}
      data-testid={`guild-row-${guild.id}`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        {guild.iconUrl ? (
          <img src={guild.iconUrl} alt="" className="h-9 w-9 rounded-lg" />
        ) : (
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-scanny-border bg-scanny-surface-muted font-mono text-xs text-scanny-muted">
            {guild.name.slice(0, 2).toUpperCase()}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-scanny-text">{guild.name}</p>
          <p className="truncate font-mono text-[11px] text-scanny-faint">{guild.id}</p>
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-2">
        {guild.memberCount !== null && (
          <span className="hidden items-center gap-1 text-[11px] text-scanny-muted sm:inline-flex">
            <Users className="h-3 w-3" /> {guild.memberCount}
          </span>
        )}
        {owned ? (
          guild.hasBot ? (
            <button
              type="button"
              onClick={onUninstall}
              disabled={busy}
              data-testid={`button-uninstall-${guild.id}`}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-scanny-rose/30 px-2.5 text-xs font-medium text-scanny-rose hover:bg-scanny-rose/10 disabled:opacity-50"
            >
              {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              Uninstall
            </button>
          ) : (
            <button
              type="button"
              onClick={onInstall}
              disabled={busy}
              data-testid={`button-install-${guild.id}`}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-scanny-accent/30 bg-scanny-accent/10 px-2.5 text-xs font-medium text-scanny-accent hover:bg-scanny-accent/20 disabled:opacity-50"
            >
              {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Install
            </button>
          )
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full border border-scanny-accent/25 bg-scanny-accent/10 px-2 py-0.5 text-[11px] text-scanny-accent">
            <Check className="h-3 w-3" /> installed
          </span>
        )}
      </div>
    </li>
  );
}

export default function GuildsPanel({ role }: { role?: string | null }) {
  const [data, setData] = useState<GuildsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedGuildId, setSelectedGuildId] = useState<string | null>(null);
  const [globalStats, setGlobalStats] = useState<Summary | null>(null);
  const [guildStats, setGuildStats] = useState<Record<string, Summary | null>>({});

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/discord/guilds", { credentials: "same-origin" });
      if (!response.ok) throw new Error(`Could not load servers (HTTP ${response.status}).`);
      const payload = (await response.json()) as GuildsResponse;
      setData(payload);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load servers.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, role]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/callers/leaderboard?timeframe=all&sortBy=hitRate");
        if (!response.ok) return;
        const payload = (await response.json()) as { entries?: EntryRow[] };
        setGlobalStats(summarize(payload.entries ?? []));
      } catch {
        /* stats are best-effort */
      }
    })();
  }, [role]);

  useEffect(() => {
    if (!selectedGuildId) return;
    void (async () => {
      try {
        const response = await fetch(
          `/api/callers/leaderboard?timeframe=all&sortBy=hitRate&guildId=${encodeURIComponent(selectedGuildId)}`,
        );
        if (!response.ok) return;
        const payload = (await response.json()) as { entries?: EntryRow[] };
        setGuildStats((current) => ({
          ...current,
          [selectedGuildId]: summarize(payload.entries ?? []),
        }));
      } catch {
        /* stats are best-effort */
      }
    })();
  }, [selectedGuildId]);

  async function uninstall(guildId: string) {
    setBusyId(guildId);
    setError(null);
    try {
      const response = await fetch(
        `/api/admin/discord/guilds/${encodeURIComponent(guildId)}/uninstall`,
        { method: "POST", credentials: "same-origin" },
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? `Uninstall failed (HTTP ${response.status}).`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the bot.");
    } finally {
      setBusyId(null);
    }
  }

  async function install(guildId: string) {
    setBusyId(guildId);
    setError(null);
    try {
      const response = await fetch(
        `/api/admin/discord/guilds/${encodeURIComponent(guildId)}/invite`,
        { credentials: "same-origin" },
      );
      const payload = (await response.json()) as { url?: string; error?: string };
      if (!response.ok || !payload.url) {
        throw new Error(payload.error ?? "Could not build the install link.");
      }
      window.location.href = payload.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not build the install link.");
    } finally {
      setBusyId(null);
    }
  }

  const owned = data?.owned ?? [];
  const joined = data?.joined ?? [];
  const selectedGuild =
    [...owned, ...joined].find((guild) => guild.id === selectedGuildId) ?? null;
  const selectedStats = selectedGuildId ? guildStats[selectedGuildId] ?? null : null;

  return (
    <section className="mt-6 space-y-4" data-testid="guilds-panel">
      <div className="scanny-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-scanny-accent/20 bg-scanny-accent/10 text-scanny-accent">
            <Server className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-scanny-text">Your servers</h2>
            <p className="mt-0.5 text-xs text-scanny-muted">
              {data?.canManageAll
                ? "Every server the bot is installed in. You can install or remove it anywhere."
                : "Servers you own can install or uninstall the bot. Servers you are in with the bot are listed below."}
            </p>
          </div>
        </div>
        <span className="rounded-full border border-scanny-border bg-scanny-surface px-3 py-1 font-mono text-xs text-scanny-muted">
          {owned.length + joined.length} servers
        </span>
      </div>

      {error && (
        <div
          className="rounded-lg border border-scanny-rose/30 bg-scanny-rose/10 px-4 py-3 text-sm text-scanny-rose"
          role="alert"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="scanny-panel rounded-xl p-6">
          <div className="h-4 w-40 animate-pulse rounded bg-scanny-surface-raised" />
          <div className="mt-4 h-14 animate-pulse rounded-lg bg-scanny-surface-raised/70" />
        </div>
      ) : (
        <>
          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-scanny-muted">
              Servers you own
            </h3>
            {owned.length === 0 ? (
              <div className="rounded-xl border border-dashed border-scanny-border p-6 text-center text-sm text-scanny-faint">
                No servers of your own yet. Create or own a Discord server, then come back.
              </div>
            ) : (
              <ul className="space-y-2">
                {owned.map((guild) => (
                  <GuildRow
                    key={guild.id}
                    guild={guild}
                    owned
                    selected={selectedGuildId === guild.id}
                    onSelect={() => setSelectedGuildId(guild.id)}
                    onUninstall={() => void uninstall(guild.id)}
                    onInstall={() => void install(guild.id)}
                    busy={busyId === guild.id}
                  />
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-scanny-muted">
              Servers you are in with the bot
            </h3>
            {joined.length === 0 ? (
              <div className="rounded-xl border border-dashed border-scanny-border p-6 text-center text-sm text-scanny-faint">
                You are not a member of any other server that has the bot.
              </div>
            ) : (
              <ul className="space-y-2">
                {joined.map((guild) => (
                  <GuildRow
                    key={guild.id}
                    guild={guild}
                    owned={false}
                    selected={selectedGuildId === guild.id}
                    onSelect={() => setSelectedGuildId(guild.id)}
                    busy={false}
                  />
                ))}
              </ul>
            )}
          </div>

          {globalStats && (
            <div>
              <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-scanny-muted">
                <Globe2 className="h-3.5 w-3.5" /> Your statistics — all servers
              </h3>
              <SummaryRow label="Global" summary={globalStats} />
            </div>
          )}

          {selectedGuild && (
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-scanny-muted">
                {selectedGuild.name}
              </h3>
              {selectedStats ? (
                <SummaryRow label={selectedGuild.name} summary={selectedStats} />
              ) : (
                <div className="scanny-panel rounded-xl p-4 text-xs text-scanny-faint">
                  Loading server statistics…
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
