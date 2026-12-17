import app from "./app";
import { logger } from "./lib/logger";
import { ensureSeededTreasuryAndDemoData } from "./services/treasuryVaultEngine";
import { startDiscordBotIfConfigured } from "./services/discordBot";
import { startTelegramBotIfConfigured } from "./services/telegramBot";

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
  void ensureSeededTreasuryAndDemoData()
    .then(async () => {
      await Promise.all([
        startDiscordBotIfConfigured(),
        startTelegramBotIfConfigured(),
      ]);
    })
    .catch((bootErr) => {
      logger.error({ err: bootErr }, "Background bootstrap error");
    });
});
