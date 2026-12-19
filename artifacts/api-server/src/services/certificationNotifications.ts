import type { Caller } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { sendDiscordMonetizationWelcome } from "./discordBot";
import { generateMonetizationCardImage } from "./monetizationCard";
import { sendTelegramMonetizationWelcome } from "./telegramBot";

export type CertificationNotificationResult = {
  status: "sent" | "failed" | "skipped";
  platform: "discord" | "telegram" | "unknown";
  message: string;
};

export async function notifyCallerMonetized(
  caller: Caller,
): Promise<CertificationNotificationResult> {
  const isTelegram = caller.discordUserId.startsWith("telegram:");
  const platform = isTelegram
    ? "telegram"
    : /^\d{17,22}$/.test(caller.discordUserId)
      ? "discord"
      : "unknown";

  if (platform === "unknown") {
    return {
      status: "skipped",
      platform,
      message: "No live Discord or Telegram user is linked to this caller.",
    };
  }

  try {
    const image = await generateMonetizationCardImage();
    if (platform === "telegram") {
      const telegramUserId = caller.discordUserId.slice("telegram:".length);
      await sendTelegramMonetizationWelcome(telegramUserId, image);
    } else {
      await sendDiscordMonetizationWelcome(caller.discordUserId, image);
    }

    return {
      status: "sent",
      platform,
      message: `The congratulations card and payout-wallet instructions were sent by ${platform === "discord" ? "Discord" : "Telegram"} DM.`,
    };
  } catch {
    logger.warn(
      { callerId: caller.id, platform },
      "Caller monetization welcome notification could not be delivered",
    );
    return {
      status: "failed",
      platform,
      message:
        platform === "telegram"
          ? "Telegram could not deliver a private message. The caller must start a private chat with the bot before you retry."
          : "Discord could not deliver a DM. Ask the caller to allow DMs from this server, then retry.",
    };
  }
}
