import {
  AlertTriangle,
  Check,
  CircleHelp,
  Clock3,
  Database,
  RefreshCw,
  Server,
  ShieldAlert,
  WifiOff,
} from "lucide-react";
import type { AdminOperationsResponse } from "@workspace/api-client-react";

type SystemStatus = AdminOperationsResponse["systems"][number]["status"];

const statusPresentation: Record<
  SystemStatus,
  { label: string; tone: string; Icon: typeof Check }
> = {
  healthy: {
    label: "Healthy",
    tone: "border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-200",
    Icon: Check,
  },
  degraded: {
    label: "Degraded",
    tone: "border-amber-500/30 bg-amber-500/[0.08] text-amber-200",
    Icon: AlertTriangle,
  },
  offline: {
    label: "Offline",
    tone: "border-rose-500/30 bg-rose-500/[0.08] text-rose-200",
    Icon: WifiOff,
  },
  stale: {
    label: "Stale",
    tone: "border-orange-400/30 bg-orange-400/[0.08] text-orange-200",
    Icon: Clock3,
  },
  unknown: {
    label: "Unknown",
    tone: "border-slate-600/60 bg-slate-800/70 text-slate-300",
    Icon: CircleHelp,
  },
};

function formatDate(value: string | null | undefined) {
  if (!value) return "Not reported";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "Not reported"
    : parsed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function formatUptime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "Unknown";
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  return days > 0
    ? `${days}d ${hours}h ${minutes}m`
    : hours > 0
      ? `${hours}h ${minutes}m`
      : `${minutes}m`;
}

function safeSummary(value: string) {
  return value
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[URL hidden]")
    .replace(
      /\b(?:api[_ -]?key|access[_ -]?token|secret|password|authorization|bearer)\b\s*[:=]\s*\S+/gi,
      "[credential hidden]",
    )
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, "[identifier hidden]")
    .replace(/\b\d{15,}\b/g, "[identifier hidden]");
}

function StatusChip({ status }: { status: SystemStatus }) {
  const presentation = statusPresentation[status] ?? statusPresentation.unknown;
  const Icon = presentation.Icon;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] ${presentation.tone}`}
      data-testid={`status-operation-${status}`}
    >
      <Icon className="h-3 w-3" />
      {presentation.label}
    </span>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-4" data-testid="operations-loading">
      <div className="h-24 animate-pulse rounded-xl border border-slate-800 bg-slate-900/70" />
      <div className="grid gap-3 sm:grid-cols-2">
        {[0, 1, 2, 3].map((item) => (
          <div
            key={item}
            className="h-36 animate-pulse rounded-xl border border-slate-800 bg-slate-900/70"
          />
        ))}
      </div>
    </div>
  );
}

export default function OperationsPanel({
  data,
  isLoading,
  isError,
  isFetching,
  refetch,
}: {
  data: AdminOperationsResponse | undefined;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}) {
  if (isLoading && !data) return <LoadingSkeleton />;

  if (!data && isError) {
    return (
      <section
        className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] p-5 sm:p-6"
        data-testid="operations-request-error"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 p-2 text-rose-200">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-rose-100">Operations status unavailable</p>
            <p className="mt-1 max-w-xl text-xs leading-5 text-rose-100/65">
              The status request did not complete. No diagnostic details are available to show.
            </p>
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              data-testid="button-retry-operations"
              className="mt-4 inline-flex min-h-9 items-center gap-2 rounded-lg border border-rose-300/20 px-3 py-2 text-xs font-medium text-rose-100 transition hover:bg-rose-500/10 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
              Retry status check
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!data) {
    return (
      <section
        className="rounded-xl border border-slate-700/70 bg-slate-900/50 p-6 text-center"
        data-testid="operations-unknown-state"
      >
        <CircleHelp className="mx-auto h-5 w-5 text-slate-500" />
        <h3 className="mt-3 text-sm font-semibold text-slate-200">Status not yet reported</h3>
        <p className="mt-1 text-xs text-slate-500">
          Waiting for the first authorized operations snapshot.
        </p>
      </section>
    );
  }

  const systems = data.systems ?? [];
  const counts = systems.reduce(
    (result, system) => {
      const status = statusPresentation[system.status] ? system.status : "unknown";
      result[status] += 1;
      return result;
    },
    { healthy: 0, degraded: 0, offline: 0, stale: 0, unknown: 0 },
  );
  const attentionCount = counts.degraded + counts.offline + counts.stale + counts.unknown;

  return (
    <section className="space-y-4" data-testid="operations-panel">
      {isError && (
        <div
          className="flex items-start gap-3 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-4 py-3"
          role="status"
          data-testid="operations-stale-snapshot"
        >
          <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <p className="text-xs leading-5 text-amber-100/80">
            The latest refresh failed. Showing the last successful snapshot; timestamps indicate its age.
          </p>
        </div>
      )}

      <div className="relative overflow-hidden rounded-xl border border-slate-800 bg-slate-900/65 p-4 sm:p-5">
        <div className="pointer-events-none absolute -right-12 -top-20 h-52 w-52 rounded-full border border-cyan-400/[0.08]" />
        <div className="pointer-events-none absolute -right-1 -top-10 h-32 w-32 rounded-full border border-cyan-400/[0.08]" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg border border-cyan-400/20 bg-cyan-400/[0.07] p-2.5 text-cyan-200">
              <Server className="h-4 w-4" />
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300/80">
                Private control room
              </p>
              <h2 className="mt-1 text-lg font-semibold tracking-tight text-slate-100">
                Operations status
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Authorized service health and provider checks
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            data-testid="button-refresh-operations"
            className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-cyan-500/30 hover:text-cyan-100 disabled:cursor-wait disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            {isFetching ? "Checking…" : "Refresh"}
          </button>
        </div>
        <div className="relative mt-5 grid gap-3 border-t border-slate-800/80 pt-4 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <div>
            <p className="text-[9px] uppercase tracking-[0.16em] text-slate-500">Snapshot checked</p>
            <p className="mt-1 font-mono text-xs text-slate-300" data-testid="text-operations-checked-at">
              {formatDate(data.checkedAt)}
            </p>
          </div>
          <div className="border-l border-slate-800 pl-3">
            <p className="text-[9px] uppercase tracking-[0.16em] text-slate-500">Process uptime</p>
            <p className="mt-1 font-mono text-xs text-slate-300" data-testid="text-operations-uptime">
              {formatUptime(data.processUptimeSeconds)}
            </p>
          </div>
          <div className="border-l border-slate-800 pl-3">
            <p className="text-[9px] uppercase tracking-[0.16em] text-slate-500">Needs attention</p>
            <p
              className={`mt-1 font-mono text-xs ${attentionCount ? "text-amber-200" : "text-emerald-200"}`}
              data-testid="text-operations-attention-count"
            >
              {attentionCount} of {systems.length}
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <Database className="h-3.5 w-3.5 text-cyan-300" />
          System checks
          <span className="font-mono text-[10px] font-normal text-slate-500">{systems.length}</span>
        </div>
        <p className="text-[10px] text-slate-500" data-testid="text-operations-refresh-cadence">
          Automatic refresh every 30 seconds
        </p>
      </div>

      {systems.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {systems.map((system, index) => {
            const status = statusPresentation[system.status] ? system.status : "unknown";
            return (
              <article
                key={`${system.label}-${index}`}
                className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/50 p-4 transition-colors hover:border-slate-700"
                data-testid={`card-operation-system-${index}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-100" data-testid={`text-operation-label-${index}`}>
                      {system.label}
                    </p>
                    <p className="mt-1 text-[10px] text-slate-500">
                      Checked {formatDate(system.checkedAt)}
                    </p>
                  </div>
                  <StatusChip status={status} />
                </div>
                {system.detail && (
                  <p className="mt-3 text-xs leading-5 text-slate-400" data-testid={`text-operation-detail-${index}`}>
                    {safeSummary(system.detail)}
                  </p>
                )}
                <div className="mt-3 grid gap-2 border-t border-slate-800/80 pt-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <p className="text-[9px] uppercase tracking-[0.14em] text-slate-600">Last success</p>
                    <p className="mt-1 truncate font-mono text-[10px] text-slate-400" data-testid={`text-operation-last-success-${index}`}>
                      {formatDate(system.lastSuccessAt)}
                    </p>
                  </div>
                  {system.lastError && (
                    <div className="min-w-0">
                      <p className="text-[9px] uppercase tracking-[0.14em] text-rose-300/70">Redacted summary</p>
                      <p className="mt-1 text-[10px] leading-4 text-rose-100/75" data-testid={`text-operation-error-summary-${index}`}>
                        {safeSummary(system.lastError)}
                      </p>
                    </div>
                  )}
                </div>
                {system.nextAction && (
                  <div className="mt-3 rounded-md border border-cyan-500/10 bg-cyan-500/[0.035] px-2.5 py-2">
                    <p className="text-[9px] uppercase tracking-[0.14em] text-cyan-300/65">Next action</p>
                    <p className="mt-1 text-[10px] leading-4 text-cyan-100/80" data-testid={`text-operation-next-action-${index}`}>
                      {safeSummary(system.nextAction)}
                    </p>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <div
          className="rounded-xl border border-dashed border-slate-700 p-8 text-center"
          data-testid="operations-empty"
        >
          <CircleHelp className="mx-auto h-5 w-5 text-slate-500" />
          <p className="mt-3 text-sm font-medium text-slate-300">No system checks reported</p>
          <p className="mt-1 text-xs text-slate-500">The authorized status response contains no systems yet.</p>
        </div>
      )}

      <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-slate-800 px-1 pt-3">
        {(["healthy", "degraded", "offline", "stale", "unknown"] as const).map((status) => (
          <span
            key={status}
            className="inline-flex items-center gap-1.5 text-[10px] text-slate-500"
            data-testid={`legend-operation-${status}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                status === "healthy"
                  ? "bg-emerald-400"
                  : status === "degraded"
                    ? "bg-amber-400"
                    : status === "offline"
                      ? "bg-rose-400"
                      : status === "stale"
                        ? "bg-orange-300"
                        : "bg-slate-500"
              }`}
            />
            {status} <span className="font-mono">({counts[status]})</span>
          </span>
        ))}
      </div>
    </section>
  );
}
