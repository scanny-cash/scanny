export type OperationSignalId =
  | "discord"
  | "telegram"
  | "dexScreener"
  | "rugCheck"
  | "solanaTracker"
  | "webacy"
  | "chartData"
  | "treasuryWatcher"
  | "tradingWalletWatcher"
  | "callOutcomeTracker"
  | "rewardPayouts"
  | "cardDelivery";

export type OperationStatus =
  | "healthy"
  | "degraded"
  | "offline"
  | "stale"
  | "unknown";

export interface OperationSignal {
  checkedAt: Date;
  lastSuccessAt: Date | null;
  error: string | null;
}

const signals = new Map<OperationSignalId, OperationSignal>();
const SAFE_ERROR_SUMMARIES = new Set([
  "Discord connection was interrupted.",
  "Discord connection could not be established.",
  "Telegram API request failed.",
  "Telegram API rejected a request.",
  "Telegram connection could not be established.",
  "Telegram polling stopped.",
  "Provider request failed.",
  "Provider returned invalid data.",
  "Solana Tracker credentials are not configured.",
  "Webacy credentials are not configured.",
  "Chart provider request failed.",
  "Chart provider returned no usable data.",
  "One or more earnings-card deliveries failed.",
  "One or more card or notification deliveries failed.",
  "Treasury watcher polling failed.",
  "Trading wallet watcher polling failed.",
  "Call outcome tracker polling failed.",
  "Reward payout worker failed.",
]);

export function recordOperationSignal(
  id: OperationSignalId,
  success: boolean,
  safeError: string | null = null,
  at = new Date(),
): void {
  const previous = signals.get(id);
  signals.set(id, {
    checkedAt: at,
    lastSuccessAt: success ? at : (previous?.lastSuccessAt ?? null),
    error: success
      ? null
      : safeError && SAFE_ERROR_SUMMARIES.has(safeError)
        ? safeError
        : "Recent operation failed.",
  });
}

export function getOperationSignal(
  id: OperationSignalId,
): OperationSignal | null {
  return signals.get(id) ?? null;
}

export function resolveOperationSignalStatus(
  signal: OperationSignal | null,
  now = Date.now(),
  staleAfterMs = 15 * 60_000,
): OperationStatus {
  if (!signal) return "unknown";
  if (now - signal.checkedAt.getTime() > staleAfterMs) return "stale";
  return signal.error ? "degraded" : "healthy";
}

export function resolveConnectionStatus(connected: boolean): OperationStatus {
  return connected ? "healthy" : "offline";
}

export function resetOperationSignalsForTests(): void {
  signals.clear();
}
