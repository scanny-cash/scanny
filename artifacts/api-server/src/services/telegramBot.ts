import { logger } from "../lib/logger";
import { executeDiscordCommand } from "./discordBot";
import { extractSolanaAddresses } from "./solanaScanner";

interface TelegramImageAttachment {
  fileName: string;
  data: Buffer;
}

interface TelegramUser {
  id: number;
  username?: string;
  first_name: string;
  last_name?: string;
  is_bot?: boolean;
}

interface TelegramProfilePhotoSize {
  file_id: string;
  width: number;
  height: number;
}

interface TelegramUserProfilePhotos {
  photos: TelegramProfilePhotoSize[][];
}

interface TelegramFile {
  file_path?: string;
}

interface TelegramMessage {
  text?: string;
  from?: TelegramUser;
  chat: { id: number; type: string };
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

interface TelegramApiResponse<T> {
  ok: boolean;
  result: T;
  description?: string;
}

class TelegramApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

export interface TelegramBotStatus {
  connected: boolean;
  botTag: string | null;
  lastError: string | null;
}

let telegramBotStatus: TelegramBotStatus = {
  connected: false,
  botTag: null,
  lastError: null,
};

export function getTelegramBotStatus(): TelegramBotStatus {
  return telegramBotStatus;
}

async function telegramApi<T>(
  token: string,
  method: string,
  body?: Record<string, unknown>,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(35_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network request failed";
    throw new Error(
      message
        .replaceAll(token, "[redacted]")
        .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]"),
    );
  }

  const payload = (await response.json()) as TelegramApiResponse<T>;
  if (!response.ok || !payload.ok) {
    throw new TelegramApiError(
      `Telegram API ${method} failed: ${payload.description ?? `HTTP ${response.status}`}`,
      response.status || 400,
    );
  }
  return payload.result;
}

export function normalizeTelegramCommand(input: string): string {
  return input.replace(
    /^\/([a-z0-9_]+)(?:@[a-z0-9_]+)?/i,
    (_match, command: string) => `/${command}`,
  );
}

export function formatTelegramResult(result: {
  content?: string;
  embed?: {
    title: string;
    url: string;
    description: string;
    fields: { name: string; value: string }[];
    footerText: string;
  };
  imageAttachment?: TelegramImageAttachment;
}): string {
  const sections: string[] = [];
  if (result.embed) {
    sections.push(result.embed.title);
    if (result.embed.description) sections.push(result.embed.description);
    for (const field of result.embed.fields) {
      sections.push(`${field.name}\n${field.value}`);
    }
    if (result.embed.url) sections.push(result.embed.url);
    if (result.embed.footerText) sections.push(result.embed.footerText);
  }
  if (result.content) sections.unshift(result.content);

  const plainText = sections
    .join("\n\n")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]*)`/g, "$1");
  return plainText.length > 3900
    ? `${plainText.slice(0, 3890)}\n\n[Message shortened]`
    : plainText || "Command completed.";
}

async function telegramSendPhoto(
  token: string,
  chatId: number,
  image: TelegramImageAttachment,
  caption?: string,
): Promise<void> {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  if (caption) form.append("caption", caption);
  form.append(
    "photo",
    new Blob([new Uint8Array(image.data)], { type: "image/png" }),
    image.fileName,
  );

  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(35_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network request failed";
    throw new Error(
      message
        .replaceAll(token, "[redacted]")
        .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]"),
    );
  }

  const payload = (await response.json()) as TelegramApiResponse<unknown>;
  if (!response.ok || !payload.ok) {
    throw new TelegramApiError(
      `Telegram API sendPhoto failed: ${payload.description ?? `HTTP ${response.status}`}`,
      response.status || 400,
    );
  }
}

async function getTelegramProfilePhotoDataUri(
  token: string,
  userId: number,
): Promise<string | null> {
  try {
    const profile = await telegramApi<TelegramUserProfilePhotos>(
      token,
      "getUserProfilePhotos",
      { user_id: userId, limit: 1 },
    );
    const photoSizes = profile.photos[0];
    if (!photoSizes?.length) return null;
    const largestPhoto = photoSizes.reduce((largest, photo) =>
      photo.width * photo.height > largest.width * largest.height
        ? photo
        : largest,
    );
    const file = await telegramApi<TelegramFile>(token, "getFile", {
      file_id: largestPhoto.file_id,
    });
    if (!file.file_path || file.file_path.split("/").includes("..")) return null;
    const filePath = file.file_path
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    const response = await fetch(
      `https://api.telegram.org/file/bot${token}/${filePath}`,
      {
        signal: AbortSignal.timeout(2500),
        redirect: "error",
        headers: { Accept: "image/png,image/jpeg" },
      },
    );
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
    if (!contentType || !["image/png", "image/jpeg"].includes(contentType)) {
      return null;
    }
    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > 1_000_000) return null;
    const image = new Uint8Array(await response.arrayBuffer());
    if (image.length === 0 || image.length > 1_000_000) return null;
    return `data:${contentType};base64,${Buffer.from(image).toString("base64")}`;
  } catch {
    return null;
  }
}

function getTelegramCommandContext(
  message: TelegramMessage,
  callerAvatarDataUri?: string | null,
) {
  const user = message.from;
  const username = user?.username ?? `telegram_${user?.id ?? "unknown"}`;
  const displayName = [user?.first_name, user?.last_name]
    .filter(Boolean)
    .join(" ");
  const chatId = String(message.chat.id);
  const isGroup =
    message.chat.type === "group" || message.chat.type === "supergroup";

  return {
    discordUserId: `telegram:${user?.id ?? "unknown"}`,
    username,
    displayName: displayName || username,
    channelId: `telegram:${chatId}`,
    guildId: isGroup ? `telegram:${chatId}` : "telegram-private",
    ...(callerAvatarDataUri ? { callerAvatarDataUri } : {}),
  };
}

export async function startTelegramBotIfConfigured(): Promise<void> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  if (!token) {
    telegramBotStatus = {
      connected: false,
      botTag: null,
      lastError: null,
    };
    logger.info("TELEGRAM_BOT_TOKEN not set; Telegram bot is disabled.");
    return;
  }

  try {
    const me = await telegramApi<TelegramUser>(token, "getMe");
    telegramBotStatus = {
      connected: true,
      botTag: me.username ?? null,
      lastError: null,
    };
    logger.info({ botTag: me.username }, "Telegram bot connected");
    void pollTelegramUpdates(token);
  } catch (err) {
    const message = getSafeTelegramError(err, token);
    telegramBotStatus = {
      connected: false,
      botTag: null,
      lastError: message,
    };
    logger.error({ error: message }, "Telegram bot failed to connect");
  }
}

function getSafeTelegramError(err: unknown, token: string): string {
  const message = err instanceof Error ? err.message : String(err);
  return message
    .replaceAll(token, "[redacted]")
    .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]");
}

async function pollTelegramUpdates(token: string): Promise<void> {
  let offset = 0;

  while (telegramBotStatus.connected) {
    try {
      const updates = await telegramApi<TelegramUpdate[]>(token, "getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message"],
      });

      for (const update of updates) {
        offset = update.update_id + 1;
        const message = update.message;
        if (!message?.text || message.from?.is_bot) continue;

        const input = normalizeTelegramCommand(message.text);
        const isCommand = input.startsWith("/");
        const hasAddress = extractSolanaAddresses(input).length > 0;
        if (!isCommand && !hasAddress) continue;

        try {
          const commandName = input.split(/\s/, 1)[0]?.toLowerCase();
          const callerAvatarDataUri =
            commandName === "/pnl" && message.from?.id
              ? await getTelegramProfilePhotoDataUri(token, message.from.id)
              : null;
          const result = await executeDiscordCommand(
            input,
            getTelegramCommandContext(message, callerAvatarDataUri),
          );
          const text = formatTelegramResult(result);
          if (result.imageAttachment) {
            let photoSent = false;
            try {
              await telegramSendPhoto(
                token,
                message.chat.id,
                result.imageAttachment,
              );
              photoSent = true;
            } catch (err) {
              logger.warn(
                { error: getSafeTelegramError(err, token) },
                "Telegram PnL card delivery failed",
              );
            }
            if (!photoSent) {
              await telegramApi(token, "sendMessage", {
                chat_id: message.chat.id,
                text,
                disable_web_page_preview: true,
              });
            }
          } else {
            await telegramApi(token, "sendMessage", {
              chat_id: message.chat.id,
              text,
              disable_web_page_preview: true,
            });
          }
        } catch (err) {
          const errorMessage = getSafeTelegramError(err, token);
          logger.warn({ error: errorMessage }, "Telegram bot command failed");
          await telegramApi(token, "sendMessage", {
            chat_id: message.chat.id,
            text: `Unable to run that command: ${errorMessage}`,
          });
        }
      }
    } catch (err) {
      const message = getSafeTelegramError(err, token);
      telegramBotStatus.lastError = message;
      if (
        err instanceof TelegramApiError &&
        err.statusCode !== 429 &&
        err.statusCode < 500
      ) {
        telegramBotStatus.connected = false;
        logger.error({ error: message }, "Telegram bot polling stopped");
        return;
      }
      logger.warn({ error: message }, "Telegram update polling failed");
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}
