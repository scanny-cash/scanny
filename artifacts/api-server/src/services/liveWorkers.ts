interface LiveWorkers {
  startDiscord: () => Promise<void>;
  startTelegram: () => Promise<void>;
  startTreasuryWatcher: () => void;
  startTradingWalletWatcher?: () => void;
  startCallOutcomeTracker?: () => void;
  startOpenPositionMonitor?: () => void;
  startTradingDailyDigest?: () => void;
  startSmartMoneyWatcher?: () => void;
  startPrivateTraderOutbox?: () => void;
  startRewardPayoutWorker?: () => void;
}

// Shared live credentials may exist in preview. Only the production process
// may consume messages or watch payments; the preview still serves HTTP.
export async function startLiveWorkers(
  environment: string | undefined,
  workers: LiveWorkers,
): Promise<boolean> {
  if (environment !== "production") return false;
  try {
    await Promise.all([workers.startDiscord(), workers.startTelegram()]);
  } finally {
    workers.startTreasuryWatcher();
    workers.startTradingWalletWatcher?.();
    workers.startCallOutcomeTracker?.();
    workers.startOpenPositionMonitor?.();
    workers.startTradingDailyDigest?.();
    workers.startSmartMoneyWatcher?.();
    workers.startPrivateTraderOutbox?.();
    workers.startRewardPayoutWorker?.();
  }
  return true;
}
