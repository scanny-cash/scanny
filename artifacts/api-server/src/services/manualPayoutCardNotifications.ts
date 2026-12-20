import type { GroupCaller } from "./callerGroupService";
import { logger } from "../lib/logger";
import { getCallerServerDestination } from "./certificationNotifications";
import { sendDiscordManualPayoutCard } from "./discordBot";
import { sendTelegramManualPayoutCard } from "./telegramBot";
import { generateEarningsCardImage } from "./pnlCard";

export type ManualPayoutCardDelivery = {
  status: "sent" | "partial" | "failed";
  privateSent: boolean;
  serverSent: boolean;
  message: string;
};

export async function sendManualPayoutCard(input: {
  caller: GroupCaller;
  amountUsd: number;
  sendPrivate: boolean;
  sendServer: boolean;
}): Promise<ManualPayoutCardDelivery> {
  const { caller, amountUsd, sendPrivate, sendServer } = input;
  const isTelegram = caller.discordUserId.startsWith("telegram:");
  const isDiscord = /^\d{17,22}$/.test(caller.discordUserId);
  if (!isTelegram && !isDiscord) {
    throw new Error("This caller does not have a supported bot account.");
  }

  const image = await generateEarningsCardImage({
    amountUsd,
    paidAt: new Date(),
  });
  let destination = null;
  if (sendServer) {
    destination = await getCallerServerDestination(
      caller.callerId,
      caller.guildId,
      isTelegram ? "telegram" : "discord",
    );
  }

  let privateSent = false;
  let serverSent = false;
  const privateErrors: string[] = [];
  const serverErrors: string[] = [];

  if (sendPrivate) {
    try {
      if (isTelegram) {
        await sendTelegramManualPayoutCard(caller.discordUserId, image, false);
      } else {
        await sendDiscordManualPayoutCard(caller.discordUserId, image, false);
      }
      privateSent = true;
    } catch (error) {
      privateErrors.push(error instanceof Error ? error.message : "Private delivery failed.");
      logger.warn(
        { callerId: caller.callerId, guildId: caller.guildId },
        "Manual payment card private delivery failed",
      );
    }
  }

  if (sendServer) {
    try {
      if (!destination) {
        throw new Error("No original call chat is available for this caller.");
      }
      if (isTelegram) {
        await sendTelegramManualPayoutCard(
          destination.channelId,
          image,
          true,
          caller.username,
        );
      } else {
        await sendDiscordManualPayoutCard(
          caller.discordUserId,
          image,
          true,
          destination.guildId,
          destination.channelId,
        );
      }
      serverSent = true;
    } catch (error) {
      serverErrors.push(error instanceof Error ? error.message : "Server delivery failed.");
      logger.warn(
        { callerId: caller.callerId, guildId: caller.guildId },
        "Manual payment card server delivery failed",
      );
    }
  }

  const allRequestedSent =
    (!sendPrivate || privateSent) && (!sendServer || serverSent);
  const status = allRequestedSent
    ? "sent"
    : privateSent || serverSent
      ? "partial"
      : "failed";
  const message = [
    sendPrivate ? `Private message ${privateSent ? "sent" : "failed"}` : null,
    sendServer ? `Original call chat ${serverSent ? "sent" : "failed"}` : null,
    ...privateErrors,
    ...serverErrors,
  ]
    .filter((part): part is string => Boolean(part))
    .join(". ");

  return { status, privateSent, serverSent, message };
}
