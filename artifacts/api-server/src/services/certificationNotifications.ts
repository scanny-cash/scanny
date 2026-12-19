import type { Caller } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { sendDiscordMonetizationWelcome } from "./discordBot";
import { generateMonetizationCardImage } from "./monetizationCard";
import { sendTelegramMonetizationWelcome } from "./telegramBot";

export type CertificationNotificationResult = {
  status: "sent" | "partial" | "failed" | "skipped";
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

  let image: Buffer;
  try {
    image = await generateMonetizationCardImage();
  } catch {
    logger.warn(
      { callerId: caller.id, platform },
      "Caller monetization welcome card could not be rendered",
    );
    return {
      status: "failed",
      platform,
      message: "The welcome card could not be created. Retry the notification later.",
    };
  }

  try {
    const delivery =
      platform === "telegram"
        ? await sendTelegramMonetizationWelcome(
            caller.discordUserId.slice("telegram:".length),
            caller.username,
            caller.displayName,
            image,
          )
        : await sendDiscordMonetizationWelcome(
            caller.discordUserId,
            image,
          );
    if (!delivery.cardSent) {
      logger.warn(
        { callerId: caller.id, platform },
        "Caller monetization text was delivered but the welcome card was not",
      );
      return {
        status: "partial",
        platform,
        message:
          "The congratulations message was sent, but the card was not. Select Resend welcome to try both again.",
      };
    }

    return {
      status: "sent",
      platform,
      message: `The congratulations message and card were sent by ${platform === "discord" ? "Discord" : "Telegram"} DM.`,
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
          ? "Telegram could not deliver a private message. The caller must open @Scannydotbot and tap Start before you retry."
          : "Discord could not deliver a DM. Ask the caller to allow DMs from this server, then retry.",
    };
  }
}
