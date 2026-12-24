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
    tone: "border-scanny-accent/25 bg-scanny-accent/10 text-scanny-accent",
    Icon: Check,
  },
  degraded: {
    label: "Degraded",
    tone: "border-scanny-amber/30 bg-scanny-amber/10 text-scanny-amber",
    Icon: AlertTriangle,
  },
  offline: {
    label: "Offline",
    tone: "border-scanny-rose/30 bg-scanny-rose/10 text-scanny-rose",
    Icon: WifiOff,
  },
  stale: {
    label: "Stale",
    tone: "border-scanny-amber/30 bg-scanny-amber/10 text-scanny-amber",
    Icon: Clock3,
  },
  unknown: {
    label: "Unknown",
    tone: "border-scanny-border-strong/60 bg-scanny-surface-raised/80 text-scanny-muted",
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
      <div className="h-24 animate-pulse rounded-xl border border-scanny-border bg-scanny-surface/80" />
      <div className="grid gap-3 sm:grid-cols-2">
        {[0, 1, 2, 3].map((item) => (
          <div
            key={item}
            className="h-36 animate-pulse rounded-xl border border-scanny-border bg-scanny-surface/80"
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
        className="rounded-xl border border-scanny-rose/25 bg-scanny-rose/10 p-5 sm:p-6"
        data-testid="operations-request-error"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-lg border border-scanny-rose/25 bg-scanny-rose/10 p-2 text-scanny-rose">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-scanny-rose">Operations status unavailable</p>
            <p className="mt-1 max-w-xl text-xs leading-5 text-scanny-rose/65">
              The status request did not complete. No diagnostic details are available to show.
            </p>
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              data-testid="button-retry-operations"
              className="mt-4 inline-flex min-h-9 items-center gap-2 rounded-lg border border-scanny-rose/20 px-3 py-2 text-xs font-medium text-scanny-rose transition hover:bg-scanny-rose/10 disabled:opacity-60"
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
        className="rounded-xl border border-scanny-border-strong/70 bg-scanny-surface/70 p-6 text-center"
        data-testid="operations-unknown-state"
      >
        <CircleHelp className="mx-auto h-5 w-5 text-scanny-faint" />
        <h3 className="mt-3 text-sm font-semibold text-scanny-text">Status not yet reported</h3>
        <p className="mt-1 text-xs text-scanny-faint">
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
          className="flex items-start gap-3 rounded-lg border border-scanny-amber/25 bg-scanny-amber/10 px-4 py-3"
          role="status"
          data-testid="operations-stale-snapshot"
        >
          <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-scanny-amber" />
          <p className="text-xs leading-5 text-scanny-amber/80">
            The latest refresh failed. Showing the last successful snapshot; timestamps indicate its age.
          </p>
        </div>
      )}

      <div className="scanny-panel relative overflow-hidden rounded-xl p-4 sm:p-5">
        <div className="pointer-events-none absolute -right-12 -top-20 h-52 w-52 rounded-full border border-scanny-cyan/10" />
        <div className="pointer-events-none absolute -right-1 -top-10 h-32 w-32 rounded-full border border-scanny-cyan/10" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg border border-scanny-cyan/20 bg-scanny-cyan/10 p-2.5 text-scanny-cyan">
              <Server className="h-4 w-4" />
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-scanny-cyan/80">
                Private control room
              </p>
              <h2 className="mt-1 text-lg font-semibold tracking-tight text-scanny-text">
                Operations status
              </h2>
              <p className="mt-1 text-xs text-scanny-muted">
                Authorized service health and provider checks
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            data-testid="button-refresh-operations"
            className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-scanny-border-strong bg-scanny-surface-muted/80 px-3 py-2 text-xs font-medium text-scanny-text transition hover:border-scanny-cyan/30 hover:text-scanny-cyan disabled:cursor-wait disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            {isFetching ? "Checking…" : "Refresh"}
          </button>
        </div>
        <div className="relative mt-5 grid gap-3 border-t border-scanny-border/80 pt-4 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <div>
            <p className="text-[9px] uppercase tracking-[0.16em] text-scanny-faint">Snapshot checked</p>
            <p className="mt-1 font-mono text-xs text-scanny-muted" data-testid="text-operations-checked-at">
              {formatDate(data.checkedAt)}
            </p>
          </div>
          <div className="border-l border-scanny-border pl-3">
            <p className="text-[9px] uppercase tracking-[0.16em] text-scanny-faint">Process uptime</p>
            <p className="mt-1 font-mono text-xs text-scanny-muted" data-testid="text-operations-uptime">
              {formatUptime(data.processUptimeSeconds)}
            </p>
          </div>
          <div className="border-l border-scanny-border pl-3">
            <p className="text-[9px] uppercase tracking-[0.16em] text-scanny-faint">Needs attention</p>
            <p
              className={`mt-1 font-mono text-xs ${attentionCount ? "text-scanny-amber" : "text-scanny-accent"}`}
              data-testid="text-operations-attention-count"
            >
              {attentionCount} of {systems.length}
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 text-xs font-semibold text-scanny-text">
          <Database className="h-3.5 w-3.5 text-scanny-cyan" />
          System checks
          <span className="font-mono text-[10px] font-normal text-scanny-faint">{systems.length}</span>
        </div>
        <p className="text-[10px] text-scanny-faint" data-testid="text-operations-refresh-cadence">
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
                className="scanny-panel min-w-0 rounded-xl p-4 transition-colors hover:border-scanny-border-strong"
                data-testid={`card-operation-system-${index}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-scanny-text" data-testid={`text-operation-label-${index}`}>
                      {system.label}
                    </p>
                    <p className="mt-1 text-[10px] text-scanny-faint">
                      Checked {formatDate(system.checkedAt)}
                    </p>
                  </div>
                  <StatusChip status={status} />
                </div>
                {system.detail && (
                  <p className="mt-3 text-xs leading-5 text-scanny-muted" data-testid={`text-operation-detail-${index}`}>
                    {safeSummary(system.detail)}
                  </p>
                )}
                <div className="mt-3 grid gap-2 border-t border-scanny-border/80 pt-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <p className="text-[9px] uppercase tracking-[0.14em] text-scanny-faint">Last success</p>
                    <p className="mt-1 truncate font-mono text-[10px] text-scanny-muted" data-testid={`text-operation-last-success-${index}`}>
                      {formatDate(system.lastSuccessAt)}
                    </p>
                  </div>
                  {system.lastError && (
                    <div className="min-w-0">
                      <p className="text-[9px] uppercase tracking-[0.14em] text-scanny-rose/70">Redacted summary</p>
                      <p className="mt-1 text-[10px] leading-4 text-scanny-rose/75" data-testid={`text-operation-error-summary-${index}`}>
                        {safeSummary(system.lastError)}
                      </p>
                    </div>
                  )}
                </div>
                {system.nextAction && (
                  <div className="mt-3 rounded-md border border-scanny-cyan/10 bg-scanny-cyan/5 px-2.5 py-2">
                    <p className="text-[9px] uppercase tracking-[0.14em] text-scanny-cyan/65">Next action</p>
                    <p className="mt-1 text-[10px] leading-4 text-scanny-cyan/80" data-testid={`text-operation-next-action-${index}`}>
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
          className="rounded-xl border border-dashed border-scanny-border-strong p-8 text-center"
          data-testid="operations-empty"
        >
          <CircleHelp className="mx-auto h-5 w-5 text-scanny-faint" />
          <p className="mt-3 text-sm font-medium text-scanny-muted">No system checks reported</p>
          <p className="mt-1 text-xs text-scanny-faint">The authorized status response contains no systems yet.</p>
        </div>
      )}

      <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-scanny-border px-1 pt-3">
        {(["healthy", "degraded", "offline", "stale", "unknown"] as const).map((status) => (
          <span
            key={status}
            className="inline-flex items-center gap-1.5 text-[10px] text-scanny-faint"
            data-testid={`legend-operation-${status}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                status === "healthy"
                  ? "bg-scanny-accent"
                  : status === "degraded"
                    ? "bg-scanny-amber"
                    : status === "offline"
                      ? "bg-scanny-rose"
                      : status === "stale"
                        ? "bg-orange-300"
                        : "bg-scanny-faint"
              }`}
            />
            {status} <span className="font-mono">({counts[status]})</span>
          </span>
        ))}
      </div>
    </section>
  );
}
