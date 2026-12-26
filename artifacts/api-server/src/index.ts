import app from "./app";
import { logger } from "./lib/logger";
import { startDiscordBotIfConfigured } from "./services/discordBot";
import { startTelegramBotIfConfigured } from "./services/telegramBot";
import { startTreasuryPaymentWatcher } from "./services/treasuryPaymentWatcher";
import { startTradingWalletWatcher } from "./services/tradingWalletWatcher";
import { startCallOutcomeTracker } from "./services/callOutcomeTracker";
import { startOpenPositionMonitor } from "./services/openPositionMonitor";
import { startTradingDailyDigest } from "./services/tradingDailyDigest";
import { startSmartMoneyWatcher } from "./services/smartMoneyWatcher";
import { startPrivateTraderOutbox } from "./services/privateTraderSignal";
import { startRewardPayoutWorker } from "./services/rewardPayoutService";
import { startLiveWorkers } from "./services/liveWorkers";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  void startLiveWorkers(process.env["NODE_ENV"], {
    startDiscord: startDiscordBotIfConfigured,
    startTelegram: startTelegramBotIfConfigured,
    startTreasuryWatcher: startTreasuryPaymentWatcher,
    startTradingWalletWatcher,
    startCallOutcomeTracker,
    startOpenPositionMonitor,
    startTradingDailyDigest,
    startSmartMoneyWatcher,
    startPrivateTraderOutbox,
    startRewardPayoutWorker,
  })
    .then((started) => {
      if (!started) {
        logger.info("Live bots and treasury watcher are disabled outside production; preview API remains available.");
      }
    })
    .catch((bootErr) => {
      logger.error({ err: bootErr }, "Background bootstrap error");
    });
});
