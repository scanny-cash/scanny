import { and, desc, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { callsTable, type Call } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";
import type { GroupCaller } from "./callerGroupService";
import {
  sendDiscordMonetizationAnnouncement,
  sendDiscordMonetizationWelcome,
} from "./discordBot";
import { generateMonetizationCardImage } from "./monetizationCard";
import {
  sendTelegramMonetizationAnnouncement,
  sendTelegramMonetizationWelcome,
} from "./telegramBot";
import { getTelegramAvatarDataUri } from "./telegramAvatar";
import type { CallerCertificationEvaluation } from "./certificationEngine";
import {
  postMonetizedCallerWebhook,
  type MonetizationTrigger,
} from "./monetizationWebhook";

export type CertificationNotificationResult = {
  status: "sent" | "partial" | "failed" | "skipped";
  platform: "discord" | "telegram" | "unknown";
  message: string;
};

export type CallerServerDestination = Pick<Call, "guildId" | "channelId">;

export function findCallerServerDestination(
  calls: CallerServerDestination[],
  platform: "discord" | "telegram",
): CallerServerDestination | null {
  return (
    calls.find((call) =>
      platform === "discord"
        ? /^\d{17,22}$/.test(call.guildId) &&
          /^\d{17,22}$/.test(call.channelId)
        : call.guildId.startsWith("telegram:") &&
          !call.guildId.startsWith("telegram-private") &&
          /^telegram:-\d+$/.test(call.channelId),
    ) ?? null
  );
}

export async function getCallerServerDestination(
  callerId: number,
  guildId: string,
  platform: "discord" | "telegram",
): Promise<CallerServerDestination | null> {
  const calls = await db
    .select({
      guildId: callsTable.guildId,
      channelId: callsTable.channelId,
    })
    .from(callsTable)
    .where(and(eq(callsTable.callerId, callerId), eq(callsTable.guildId, guildId)))
    .orderBy(desc(callsTable.calledAt))
    .limit(100);
  return findCallerServerDestination(calls, platform);
}

type MessageAndCardDelivery = {
  messageSent: boolean;
  cardSent: boolean;
};

function deliveryLabel(
  delivery: MessageAndCardDelivery | null,
  fallback: string,
): string {
  if (!delivery) return fallback;
  if (delivery.messageSent && delivery.cardSent) return "text and card sent";
  if (delivery.messageSent) return "text sent, card failed";
  if (delivery.cardSent) return "card sent, text failed";
  return "delivery failed";
}

export async function notifyCallerMonetized(
  caller: GroupCaller,
  context?: {
    evaluation?: CallerCertificationEvaluation | null;
    trigger?: MonetizationTrigger;
  },
): Promise<CertificationNotificationResult> {
  void postMonetizedCallerWebhook(
    {
      caller,
      evaluation: context?.evaluation ?? null,
      trigger: context?.trigger,
    },
    { warn: (msg) => logger.warn(msg) },
  );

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

  let serverDestination: CallerServerDestination | null = null;
  try {
    serverDestination = await getCallerServerDestination(
      caller.callerId,
      caller.guildId,
      platform,
    );
  } catch {
    logger.warn(
      { callerId: caller.id, platform },
      "Caller announcement destination lookup failed",
    );
  }

  let image: Buffer | undefined;
  try {
    image = await generateMonetizationCardImage(
      {
        recipientName: caller.displayName || caller.username,
        recipientAvatarDataUri: isTelegram
          ? await getTelegramAvatarDataUri(caller.discordUserId)
          : null,
      },
      { format: "png" },
    );
  } catch (err) {
    recordOperationSignal(
      "cardDelivery",
      false,
      "One or more card or notification deliveries failed.",
    );
    logger.warn(
      { err, callerId: caller.id, platform },
      "Caller monetization welcome card could not be rendered",
    );
  }

  let privateDelivery: MessageAndCardDelivery | null = null;
  try {
    privateDelivery =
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
  } catch (err) {
    logger.warn(
      { err, callerId: caller.id, platform },
      "Private monetization welcome delivery failed",
    );
  }

  let serverDelivery: MessageAndCardDelivery | null = null;
  if (serverDestination) {
    try {
      serverDelivery =
        platform === "telegram"
          ? await sendTelegramMonetizationAnnouncement(
              serverDestination.channelId.slice("telegram:".length),
              caller.username,
              caller.displayName,
              image,
            )
          : await sendDiscordMonetizationAnnouncement(
              serverDestination.guildId,
              serverDestination.channelId,
              caller.discordUserId,
              image,
            );
    } catch (err) {
      logger.warn(
        {
          err,
          callerId: caller.id,
          platform,
          guildId: serverDestination.guildId,
          channelId: serverDestination.channelId,
        },
        "Public monetization announcement delivery failed",
      );
    }
  }

  const privateComplete =
    privateDelivery?.messageSent === true && privateDelivery.cardSent === true;
  const serverComplete =
    serverDelivery?.messageSent === true && serverDelivery.cardSent === true;
  const hasAnyDelivery = [privateDelivery, serverDelivery].some(
    (delivery) => delivery?.messageSent || delivery?.cardSent,
  );
  const status =
    privateComplete && serverComplete
      ? "sent"
      : hasAnyDelivery
        ? "partial"
        : "failed";
  recordOperationSignal(
    "cardDelivery",
    status === "sent",
    status === "sent"
      ? null
      : "One or more card or notification deliveries failed.",
  );

  const privateFallback =
    platform === "telegram"
      ? "failed; the caller must open @Scannydotbot and tap Start before retrying"
      : "failed; ask the caller to allow DMs from this server, then retry";
  const serverFallback = serverDestination
    ? "failed; check the bot's permissions in the caller's latest call channel"
    : "no originating server/group channel was recorded";

  return {
    status,
    platform,
    message: `Private DM: ${deliveryLabel(privateDelivery, privateFallback)}. Server/group: ${deliveryLabel(serverDelivery, serverFallback)}.`,
  };
}
