import type { GroupCaller } from "./callerGroupService";
import { logger } from "../lib/logger";
import { getCallerServerDestination } from "./certificationNotifications";
import { sendDiscordManualPayoutCard } from "./discordBot";
import { sendTelegramManualPayoutCard } from "./telegramBot";
import { generateEarningsCardImage } from "./pnlCard";
import { recordOperationSignal } from "./operationsHealth";
import {
  createEarningsCardPreviewUrl,
  createEarningsShareUrl,
} from "./earningsCardShare";

export type ManualPayoutCardDelivery = {
  status: "sent" | "partial" | "failed";
  privateSent: boolean;
  serverSent: boolean;
  message: string;
};

export function formatManualPayoutCardMessage(
  recipient: string,
  amountUsd: number,
  hasSharePreview = false,
): string {
  const amount = amountUsd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const shareNote = hasSharePreview
    ? " Share on X opens an editable post with a preview link to this card."
    : "";
  return `🎉 Congratulations ${recipient}! Your payment of $${amount} has been sent. Your earnings card is attached.${shareNote}`;
}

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

  const paidAt = new Date();
  const image = await generateEarningsCardImage({
    amountUsd,
    paidAt,
  });
  let shareUrl: string | undefined;
  try {
    const previewUrl = createEarningsCardPreviewUrl(amountUsd, paidAt);
    if (previewUrl) {
      shareUrl = createEarningsShareUrl(
        amountUsd,
        isTelegram ? "Telegram" : "Discord",
        previewUrl,
      );
    }
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : "Invalid share configuration" },
      "Earnings card X sharing could not be configured",
    );
  }
  if (!shareUrl) {
    logger.warn(
      "Earnings card X sharing is disabled until SCANNY_PUBLIC_URL is configured.",
    );
  }
  const cardCaption = formatManualPayoutCardMessage(
    isDiscord ? `<@${caller.discordUserId}>` : `@${caller.username}`,
    amountUsd,
    Boolean(shareUrl),
  );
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
        await sendTelegramManualPayoutCard(
          caller.discordUserId,
          image,
          cardCaption,
          shareUrl,
        );
      } else {
        await sendDiscordManualPayoutCard(
          caller.discordUserId,
          image,
          cardCaption,
          shareUrl,
          false,
        );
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
          cardCaption,
          shareUrl,
        );
      } else {
        await sendDiscordManualPayoutCard(
          caller.discordUserId,
          image,
          cardCaption,
          shareUrl,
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

  recordOperationSignal(
    "cardDelivery",
    status === "sent",
    status === "sent" ? null : "One or more earnings-card deliveries failed.",
  );
  return { status, privateSent, serverSent, message };
}
