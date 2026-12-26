import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";
import { db } from "@workspace/db";
import { callersTable, callsTable, tokenScansTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import {
  canDismissScan,
  deleteDismissedScanHistoryEntry,
  executeDiscordCommand,
  formatCopyCaReply,
  recordLiveScanAndCall,
  SCAN_DISMISS_WINDOW_MS,
} from "./discordBot";
import { getOrCreateCallerGroupProfile } from "./callerGroupService";
import { syncCallerEligibility } from "./certificationEngine";
import {
  listLatestCallThesesForCoin,
  upsertCallThesis,
} from "./callThesisService";
import {
  extractSolanaAddresses,
  isValidSolanaAddress,
  type LiveTokenAnalytics,
} from "./solanaScanner";
import { normalizeTokenImageUrl } from "./pnlCard";
import { cardFileExtension, isGifBuffer } from "./chromeCardBase";
import {
  SCAN_ACTION_LABELS,
  SCAN_CARD_ACTIONS,
  SCANNY_HELP_DESCRIPTION,
  SCANNY_HELP_TITLE,
  buildHelpSections,
} from "./botPresentation";
import {
  buildCanonicalScanCard,
  buildScanCardThesisBlocks,
  escapeTelegramScanHtml,
  renderScanCardTelegramHtml,
  withThesesOnTelegramScanHtml,
  type CanonicalScanCard,
  type ScanCardThesis,
  type ScanFirstCallContext,
  type ScanInitialSnapshot,
} from "./scanCardModel";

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

interface TelegramMessage {
  text?: string;
  message_id?: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: TelegramMessage;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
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
    recordOperationSignal("telegram", false, "Telegram API request failed.");
    const message = err instanceof Error ? err.message : "Network request failed";
    throw new Error(
      message
        .replaceAll(token, "[redacted]")
        .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]"),
    );
  }

  const payload = (await response.json()) as TelegramApiResponse<T>;
  if (!response.ok || !payload.ok) {
    recordOperationSignal("telegram", false, "Telegram API rejected a request.");
    throw new TelegramApiError(
      `Telegram API ${method} failed: ${payload.description ?? `HTTP ${response.status}`}`,
      response.status || 400,
    );
  }
  recordOperationSignal("telegram", true);
  return payload.result;
}

export function normalizeTelegramCommand(input: string): string {
  return input.replace(
    /^\/([a-z0-9_]+)(?:@[a-z0-9_]+)?/i,
    (_match, command: string) => `/${command}`,
  );
}

export function isGroupPayoutWalletCommand(
  commandName: string | undefined,
  chatType: string,
): boolean {
  return commandName === "/wallet" && chatType !== "private";
}

export function routePrivateTelegramWalletReply(
  input: string,
  _chatType: string,
): string {
  // Never hijack a pasted Solana CA into /wallet — raw CAs must scan tokens in
  // both groups and DMs. Users explicitly send /wallet <address> to set payouts.
  return normalizeTelegramCommand(input.trim());
}

export function formatTelegramResult(result: {
  command?: string;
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
  if (result.command === "help" || result.command === "commands") {
    const helpSections = [
      `<b>${escapeTelegramHtml(SCANNY_HELP_TITLE)}</b>`,
      escapeTelegramHtml(SCANNY_HELP_DESCRIPTION),
      ...buildHelpSections().map(
        (section) =>
          `<b>${escapeTelegramHtml(section.name)}</b>\n${section.lines
            .map((line) => discordMarkdownToTelegramHtml(line))
            .join("\n")}`,
      ),
    ];
    const helpText = helpSections.join("\n\n");
    return helpText.length > 3900
      ? `${helpText.slice(0, 3890)}\n\n[Message shortened]`
      : helpText;
  }

  const sections: string[] = [];
  if (result.embed) {
    if (result.embed.title) {
      sections.push(`<b>${escapeTelegramHtml(result.embed.title)}</b>`);
    }
    if (result.embed.description) {
      sections.push(discordMarkdownToTelegramHtml(result.embed.description));
    }
    for (const field of result.embed.fields) {
      sections.push(
        `<b>${escapeTelegramHtml(field.name)}</b>\n${discordMarkdownToTelegramHtml(field.value)}`,
      );
    }
    if (result.embed.url) sections.push(escapeTelegramHtml(result.embed.url));
    if (result.embed.footerText) {
      sections.push(discordMarkdownToTelegramHtml(result.embed.footerText));
    }
  }
  if (result.content) {
    sections.unshift(discordMarkdownToTelegramHtml(result.content));
  }

  const htmlText = sections.join("\n\n");
  return htmlText.length > 3900
    ? `${htmlText.slice(0, 3890)}\n\n[Message shortened]`
    : htmlText || "Command completed.";
}

type TelegramInlineButton = {
  text: string;
  url?: string;
  callback_data?: string;
  /** Bot API 7.11+: copies straight to the user's clipboard, no message. */
  copy_text?: { text: string };
};

type TelegramInlineKeyboard = {
  inline_keyboard: Array<Array<TelegramInlineButton>>;
};

export function createPnlShareMarkup(
  shareUrl?: string,
): TelegramInlineKeyboard | undefined {
  if (!shareUrl) return undefined;
  return {
    inline_keyboard: [[{ text: SCAN_ACTION_LABELS.shareOnX, url: shareUrl }]],
  };
}

export interface TelegramScanMessage {
  text: string;
  imageUrl: string | null;
  replyMarkup: TelegramInlineKeyboard;
}

type TelegramScanActions = {
  scanId?: number;
  callId?: number;
};

export interface TelegramScanFormatOptions {
  scanCard?: CanonicalScanCard;
  callContext?: ScanFirstCallContext;
  initialScan?: ScanInitialSnapshot;
  firstCallText?: string;
  theses?: ScanCardThesis[];
  actions?: TelegramScanActions;
}

export function createTelegramScanActionKeyboard(
  scan: LiveTokenAnalytics,
  actions?: TelegramScanActions,
): TelegramInlineKeyboard {
  const buttons: TelegramInlineButton[] = SCAN_CARD_ACTIONS.map((action) => {
    if (action.id === "copyCa") {
      return {
        text: `${action.emoji} ${action.label}`,
        copy_text: { text: scan.mint },
      };
    }
    const callbackData =
      action.id === "close"
        ? `close:${scan.mint}`
        : action.id === "refresh"
          ? `refresh:${scan.mint}`
          : action.id === "addThesis"
            ? actions?.callId !== undefined && Number.isInteger(actions.callId)
              ? `thesis:c:${actions.callId}`
              : `thesis:m:${scan.mint}`
            : `pnl:${scan.mint}`;
    return {
      text: `${action.emoji} ${action.label}`,
      callback_data: callbackData,
    };
  });

  // Telegram forces every button in a single row into equal narrow columns, so
  // keep the exact 1:1 action order across two clean rows (3 + 2).
  return {
    inline_keyboard: [buttons.slice(0, 3), buttons.slice(3)].filter(
      (row) => row.length > 0,
    ),
  };
}

export function formatTelegramScanResult(
  scan: LiveTokenAnalytics,
  firstCallOrOptions?: string | TelegramScanFormatOptions,
  dismissal?: TelegramScanActions,
): TelegramScanMessage {
  const options: TelegramScanFormatOptions =
    typeof firstCallOrOptions === "string" || firstCallOrOptions === undefined
      ? {
          firstCallText: firstCallOrOptions,
          actions: dismissal,
        }
      : {
          ...firstCallOrOptions,
          actions: firstCallOrOptions.actions ?? dismissal,
        };

  const card =
    options.scanCard ??
    buildCanonicalScanCard(scan, options.callContext, options.initialScan);

  const text = renderScanCardTelegramHtml(card, {
    ...(options.firstCallText !== undefined
      ? { footerTextOverride: options.firstCallText }
      : {}),
    theses: options.theses,
  });

  return {
    text,
    imageUrl: scan.imageUrl
      ? (normalizeTokenImageUrl(scan.imageUrl)?.href ?? null)
      : null,
    replyMarkup: createTelegramScanActionKeyboard(scan, options.actions),
  };
}

function escapeTelegramHtml(value: string): string {
  return escapeTelegramScanHtml(value);
}

function discordMarkdownToTelegramHtml(value: string): string {
  const escaped = escapeTelegramHtml(value);
  return escaped
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<i>$2</i>");
}

async function telegramSendPhoto(
  token: string,
  chatId: number,
  image: TelegramImageAttachment,
  caption?: string,
  options?: {
    replyToMessageId?: number;
    replyMarkup?: TelegramInlineKeyboard;
  },
): Promise<void> {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  if (caption) form.append("caption", caption);
  if (caption) form.append("parse_mode", "HTML");
  if (options?.replyToMessageId !== undefined) {
    form.append(
      "reply_parameters",
      JSON.stringify({ message_id: options.replyToMessageId }),
    );
  }
  if (options?.replyMarkup) {
    form.append("reply_markup", JSON.stringify(options.replyMarkup));
  }
  const isGif =
    isGifBuffer(image.data) || image.fileName.toLowerCase().endsWith(".gif");
  const method = isGif ? "sendAnimation" : "sendPhoto";
  const fieldName = isGif ? "animation" : "photo";
  const mimeType = isGif ? "image/gif" : "image/png";
  form.append(
    fieldName,
    new Blob([new Uint8Array(image.data)], { type: mimeType }),
    image.fileName,
  );

  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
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
      `Telegram API ${method} failed: ${payload.description ?? `HTTP ${response.status}`}`,
      response.status || 400,
    );
  }
}

export async function deliverTelegramScanResult(
  scanMessage: TelegramScanMessage,
  replyToMessageId: number | undefined,
  sendText: (
    text: string,
    replyMarkup: TelegramInlineKeyboard,
    replyToMessageId: number | undefined,
    linkPreviewUrl?: string,
  ) => Promise<void>,
): Promise<void> {
  if (scanMessage.imageUrl) {
    try {
      await sendText(
        scanMessage.text,
        scanMessage.replyMarkup,
        replyToMessageId,
        scanMessage.imageUrl,
      );
      return;
    } catch {
      // Keep the scan details and controls available without the image preview.
    }
  }

  await sendText(
    scanMessage.text,
    scanMessage.replyMarkup,
    replyToMessageId,
  );
}

export async function sendTelegramMonetizationWelcome(
  telegramUserId: string,
  username: string,
  displayName: string,
  image?: Buffer,
): Promise<{ messageSent: boolean; cardSent: boolean }> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  const chatId = Number(telegramUserId);
  if (!token) throw new Error("Telegram bot is not configured.");
  if (!Number.isSafeInteger(chatId) || chatId <= 0) {
    throw new Error("Telegram user ID is invalid.");
  }
  const callerTag = /^telegram_\d+$/.test(username) ? displayName : `@${username}`;
  await telegramApi(token, "sendMessage", {
    chat_id: chatId,
    text: `🎉 Congratulations ${callerTag}, you've been monetized!\n\nTo link your payout wallet, send /wallet <Solana address> in this private chat. The bot will confirm with a masked address. Never share your seed phrase or private key. Payouts are sent manually after admin confirmation.`,
  });
  if (!image) return { messageSent: true, cardSent: false };
  try {
    await telegramSendPhoto(
      token,
      chatId,
      { fileName: `scanny-monetized.${cardFileExtension(image)}`, data: image },
    );
    return { messageSent: true, cardSent: true };
  } catch {
    return { messageSent: true, cardSent: false };
  }
}

export async function sendTelegramMonetizationAnnouncement(
  groupChatId: string,
  username: string,
  displayName: string,
  image?: Buffer,
): Promise<{ messageSent: boolean; cardSent: boolean }> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  const chatId = Number(groupChatId);
  if (!token) throw new Error("Telegram bot is not configured.");
  if (!Number.isSafeInteger(chatId) || chatId >= 0) {
    throw new Error("Telegram group chat ID is invalid.");
  }
  const callerTag = /^telegram_\d+$/.test(username) ? displayName : `@${username}`;
  await telegramApi(token, "sendMessage", {
    chat_id: chatId,
    text: `🎉 Congratulations ${callerTag}, you've been monetized!`,
  });
  if (!image) return { messageSent: true, cardSent: false };
  try {
    await telegramSendPhoto(
      token,
      chatId,
      { fileName: `scanny-monetized.${cardFileExtension(image)}`, data: image },
    );
    return { messageSent: true, cardSent: true };
  } catch {
    return { messageSent: true, cardSent: false };
  }
}

function getTelegramCommandContext(message: TelegramMessage) {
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
    guildId: isGroup ? `telegram:${chatId}` : `telegram-private:${user?.id ?? chatId}`,
  };
}

/** Publish the / command menu Telegram shows when the user types "/". */
async function registerTelegramCommandMenu(token: string): Promise<void> {
  await telegramApi(token, "setMyCommands", {
    commands: [
      { command: "scan", description: "Scan a Solana token" },
      { command: "pnl", description: "PnL card for a token or your last call" },
      { command: "status", description: "Your caller status and hit rate" },
      { command: "callstatus", description: "Your last 10 calls and monetization eligibility" },
      { command: "wallet", description: "Set your payout wallet (private chat)" },
      { command: "treasury", description: "Open the treasury on Solscan" },
      { command: "help", description: "Every Scanny command" },
    ],
  });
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
    await registerTelegramCommandMenu(token).catch((err) =>
      logger.warn(
        { error: getSafeTelegramError(err, token) },
        "Telegram command menu could not be registered",
      ),
    );
    void pollTelegramUpdates(token);
  } catch (err) {
    const message = getSafeTelegramError(err, token);
    telegramBotStatus = {
      connected: false,
      botTag: null,
      lastError: "Telegram connection could not be established.",
    };
    recordOperationSignal("telegram", false, "Telegram connection could not be established.");
    logger.error({ error: message }, "Telegram bot failed to connect");
  }
}

export async function sendTelegramManualPayoutCard(
  rawChatId: string,
  image: Buffer,
  message: string,
  shareUrl: string | undefined,
): Promise<void> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  if (!token) throw new Error("Telegram bot is not configured.");
  const chatId = Number(rawChatId.replace(/^telegram:/, ""));
  if (!Number.isSafeInteger(chatId) || chatId === 0) {
    throw new Error("Telegram chat ID is invalid.");
  }
  await telegramSendPhoto(
    token,
    chatId,
    { fileName: `scanny-payment-card.${cardFileExtension(image)}`, data: image },
    message,
    shareUrl
      ? {
          replyMarkup: {
            inline_keyboard: [[{ text: SCAN_ACTION_LABELS.shareOnX, url: shareUrl }]],
          },
        }
      : undefined,
  );
}

function getSafeTelegramError(err: unknown, token: string): string {
  const message = err instanceof Error ? err.message : String(err);
  return message
    .replaceAll(token, "[redacted]")
    .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]");
}

const pendingTelegramTheses = new Map<
  string,
  {
    mint: string;
    callId?: number;
    chatId: number;
    userId: number;
    scanMessageId?: number;
    expiresAt: number;
  }
>();

const recentTelegramScanCards = new Map<
  string,
  {
    html: string;
    replyMarkup: TelegramInlineKeyboard;
    imageUrl: string | null;
  }
>();

function telegramScanCardKey(chatId: number, messageId: number): string {
  return `${chatId}:${messageId}`;
}

function rememberTelegramScanCard(
  chatId: number,
  messageId: number | undefined,
  card: {
    html: string;
    replyMarkup: TelegramInlineKeyboard;
    imageUrl: string | null;
  },
): void {
  if (messageId === undefined) return;
  const key = telegramScanCardKey(chatId, messageId);
  recentTelegramScanCards.set(key, card);
  if (recentTelegramScanCards.size > 500) {
    const oldestKey = recentTelegramScanCards.keys().next().value;
    if (oldestKey !== undefined) recentTelegramScanCards.delete(oldestKey);
  }
}

async function loadTelegramThesisBlocks(
  guildId: string | undefined,
  mint: string,
  baseCharacters: number,
): Promise<ScanCardThesis[]> {
  if (!guildId) return [];
  try {
    const submissions = await listLatestCallThesesForCoin(guildId, mint);
    return buildScanCardThesisBlocks(submissions, baseCharacters);
  } catch {
    return [];
  }
}

function pendingThesisKey(chatId: number, userId: number): string {
  return `${chatId}:${userId}`;
}

async function handleTelegramCallbackQuery(
  token: string,
  callback: TelegramCallbackQuery,
): Promise<void> {
  const data = callback.data ?? "";
  if (data.startsWith("dismiss:")) {
    await handleTelegramScanDismiss(token, callback);
    return;
  }
  if (data.startsWith("close:")) {
    const message = callback.message;
    if (!message?.message_id) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Could not close this scan.",
      });
      return;
    }
    try {
      await telegramApi(token, "deleteMessage", {
        chat_id: message.chat.id,
        message_id: message.message_id,
      });
      recentTelegramScanCards.delete(
        telegramScanCardKey(message.chat.id, message.message_id),
      );
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
      });
    } catch (err) {
      logger.warn(
        { error: getSafeTelegramError(err, token) },
        "Could not delete closed Telegram scan message",
      );
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Could not delete this message.",
      });
    }
    return;
  }
  if (data.startsWith("copy:")) {
    const mint = data.slice("copy:".length);
    if (!isValidSolanaAddress(mint)) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "That mint is invalid.",
      });
      return;
    }
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: formatCopyCaReply(mint).slice(0, 200),
      show_alert: true,
    });
    if (callback.message?.chat.id) {
      await telegramApi(token, "sendMessage", {
        chat_id: callback.message.chat.id,
        text: `<code>${escapeTelegramHtml(formatCopyCaReply(mint))}</code>`,
        parse_mode: "HTML",
        reply_parameters: callback.message.message_id
          ? { message_id: callback.message.message_id }
          : undefined,
      });
    }
    return;
  }
  if (data.startsWith("pnl:")) {
    const mint = data.slice("pnl:".length);
    if (!isValidSolanaAddress(mint) || !callback.message) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Could not build a PnL card for that mint.",
      });
      return;
    }
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "Building PnL card…",
    });
    try {
      const ctx = getTelegramCommandContext({
        ...callback.message,
        from: callback.from,
        text: `/pnl ${mint}`,
      });
      const result = await executeDiscordCommand(`/pnl ${mint}`, ctx);
      if (result.imageAttachment) {
        await telegramSendPhoto(
          token,
          callback.message.chat.id,
          result.imageAttachment,
          undefined,
          result.xShareUrl
            ? {
                replyMarkup: {
                  inline_keyboard: [
                    [{ text: SCAN_ACTION_LABELS.shareOnX, url: result.xShareUrl }],
                  ],
                },
              }
            : undefined,
        );
      } else {
        await telegramApi(token, "sendMessage", {
          chat_id: callback.message.chat.id,
          text:
            formatTelegramResult(result) || `Could not build a PnL card for ${mint}.`,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        });
      }
    } catch (err) {
      logger.warn(
        { error: getSafeTelegramError(err, token), mint },
        "Telegram scan PnL card failed",
      );
      await telegramApi(token, "sendMessage", {
        chat_id: callback.message.chat.id,
        text: "Could not build the PnL card. Try again shortly.",
      });
    }
    return;
  }
  if (data.startsWith("refresh:")) {
    const mint = data.slice("refresh:".length);
    if (!isValidSolanaAddress(mint) || !callback.message) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Could not refresh this scan.",
      });
      return;
    }
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "Refreshing…",
    });
    try {
      const ctx = getTelegramCommandContext({
        ...callback.message,
        from: callback.from,
        text: mint,
      });
      const result = await recordLiveScanAndCall({ mint, ctx });
      const theses = await loadTelegramThesisBlocks(
        ctx.guildId,
        result.scan.mint,
        0,
      );
      const scanMessage = formatTelegramScanResult(result.scan, {
        scanCard: result.scanCard,
        theses,
        actions: { scanId: result.scanHistoryId, callId: result.call.id },
      });
      await deliverTelegramScanResult(
        scanMessage,
        callback.message.message_id,
        async (text, replyMarkup, replyToMessageId, linkPreviewUrl) => {
          const sent = await telegramApi<TelegramMessage>(token, "sendMessage", {
            chat_id: callback.message!.chat.id,
            text,
            parse_mode: "HTML",
            reply_markup: replyMarkup,
            link_preview_options: linkPreviewUrl
              ? {
                  url: linkPreviewUrl,
                  prefer_small_media: true,
                  show_above_text: true,
                }
              : { is_disabled: true },
            ...(replyToMessageId !== undefined
              ? { reply_parameters: { message_id: replyToMessageId } }
              : {}),
          });
          rememberTelegramScanCard(callback.message!.chat.id, sent.message_id, {
            html: text,
            replyMarkup,
            imageUrl: linkPreviewUrl ?? null,
          });
        },
      );
    } catch (err) {
      logger.warn(
        { error: getSafeTelegramError(err, token), mint },
        "Telegram scan refresh failed",
      );
      await telegramApi(token, "sendMessage", {
        chat_id: callback.message.chat.id,
        text: "Could not refresh this scan. Try again shortly.",
      });
    }
    return;
  }
  if (data.startsWith("thesis:")) {
    const parts = data.split(":");
    const kind = parts[1];
    const value = parts.slice(2).join(":");
    const mint =
      kind === "m" && isValidSolanaAddress(value)
        ? value
        : kind === "c"
          ? undefined
          : undefined;
    const callId =
      kind === "c" && Number.isInteger(Number(value)) ? Number(value) : undefined;
    if ((!mint && callId === undefined) || !callback.message) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "That thesis target is unavailable.",
      });
      return;
    }
    let resolvedMint = mint;
    // Resolve mint from calls table when thesis:c:<id>
    if (!resolvedMint && callId !== undefined) {
      const [call] = await db
        .select({ mint: callsTable.mint })
        .from(callsTable)
        .where(eq(callsTable.id, callId))
        .limit(1);
      resolvedMint = call?.mint;
    }
    if (!resolvedMint || !isValidSolanaAddress(resolvedMint)) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "That call could not be found.",
      });
      return;
    }
    pendingTelegramTheses.set(
      pendingThesisKey(callback.message.chat.id, callback.from.id),
      {
        mint: resolvedMint,
        callId,
        chatId: callback.message.chat.id,
        userId: callback.from.id,
        scanMessageId: callback.message.message_id,
        expiresAt: Date.now() + 5 * 60_000,
      },
    );
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "Reply with your thesis.",
    });
    await telegramApi(token, "sendMessage", {
      chat_id: callback.message.chat.id,
      text: `📝 Reply to this message with your thesis for <code>${escapeTelegramHtml(resolvedMint)}</code>.`,
      parse_mode: "HTML",
      reply_markup: {
        force_reply: true,
        selective: true,
      },
      reply_parameters: callback.message.message_id
        ? { message_id: callback.message.message_id }
        : undefined,
    });
    return;
  }

  await telegramApi(token, "answerCallbackQuery", {
    callback_query_id: callback.id,
    text: "This action is no longer available.",
  });
}

async function handleTelegramScanDismiss(
  token: string,
  callback: TelegramCallbackQuery,
): Promise<void> {
  const callbackData = /^dismiss:(\d+):(\d+)$/.exec(callback.data ?? "");
  const message = callback.message;
  if (!callbackData || !message?.message_id) {
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "This scan can no longer be undone.",
    });
    return;
  }

  const scanId = Number(callbackData[1]);
  const callId = Number(callbackData[2]);
  const discordUserId = `telegram:${callback.from.id}`;
  const channelId = `telegram:${message.chat.id}`;
  const guildId =
    message.chat.type === "group" || message.chat.type === "supergroup"
      ? `telegram:${message.chat.id}`
      : `telegram-private:${callback.from.id}`;

  const [scan] = await db
    .select({
      id: tokenScansTable.id,
      mint: tokenScansTable.mint,
      scannedByDiscordId: tokenScansTable.scannedByDiscordId,
      channelId: tokenScansTable.channelId,
      guildId: tokenScansTable.guildId,
      scannedAt: tokenScansTable.scannedAt,
    })
    .from(tokenScansTable)
    .where(eq(tokenScansTable.id, scanId))
    .limit(1);
  if (
    !scan ||
    scan.scannedByDiscordId !== discordUserId ||
    scan.channelId !== channelId ||
    scan.guildId !== guildId
  ) {
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "Only the person who started this scan can undo it.",
    });
    return;
  }
  if (!canDismissScan(scan.scannedAt.getTime())) {
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: `Scans can only be undone within ${SCAN_DISMISS_WINDOW_MS / 1000} seconds.`,
    });
    return;
  }

  const dismissed = await deleteDismissedScanHistoryEntry({
    scanId,
    mint: scan.mint,
    discordUserId,
    channelId,
    callId,
  });
  if (!dismissed) {
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "This scan or caller record is no longer available.",
    });
    return;
  }

  try {
    const [caller] = await db
      .select()
      .from(callersTable)
      .where(eq(callersTable.discordUserId, discordUserId))
      .limit(1);
    if (caller && scan.guildId) {
      const groupCaller = await getOrCreateCallerGroupProfile(caller, scan.guildId);
      await syncCallerEligibility(groupCaller.id);
    }
  } catch (err) {
    logger.warn(
      { error: getSafeTelegramError(err, token), callId },
      "Could not refresh Telegram caller status after dismissal",
    );
  }

  await telegramApi(token, "answerCallbackQuery", {
    callback_query_id: callback.id,
      text: "Scan removed from caller history.",
  });
  try {
    await telegramApi(token, "deleteMessage", {
      chat_id: message.chat.id,
      message_id: message.message_id,
    });
  } catch (err) {
    logger.warn(
      { error: getSafeTelegramError(err, token), scanId },
      "Could not delete dismissed Telegram scan message",
    );
  }
}

function isFatalTelegramPollingError(err: unknown): boolean {
  return (
    err instanceof TelegramApiError &&
    (err.statusCode === 401 || err.statusCode === 404)
  );
}

async function safeSendTelegramMessage(
  token: string,
  payload: Record<string, unknown>,
  context: string,
): Promise<void> {
  try {
    await telegramApi(token, "sendMessage", payload);
  } catch (sendErr) {
    logger.warn(
      { error: getSafeTelegramError(sendErr, token) },
      context,
    );
  }
}

// Keep the original group context for call history, but never post points to the group.
export async function deliverPrivateCallStatus(
  message: TelegramMessage,
  text: string,
  send: (payload: Record<string, unknown>) => Promise<unknown>,
): Promise<void> {
  const userId = message.from?.id;
  if (userId && !message.from?.is_bot) {
    try {
      await send({ chat_id: userId, text, parse_mode: "HTML", disable_web_page_preview: true });
      return;
    } catch {
      // A bot cannot open a private conversation until the user starts one.
    }
  }
  await send({
    chat_id: message.chat.id,
    text: "I couldn’t send your private status. Start a private chat with me and try /callstatus here again.",
  });
}

async function pollTelegramUpdates(token: string): Promise<void> {
  let offset = 0;

  while (telegramBotStatus.connected) {
    let updates: TelegramUpdate[];
    try {
      updates = await telegramApi<TelegramUpdate[]>(token, "getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message", "callback_query"],
      });
    } catch (err) {
      const message = getSafeTelegramError(err, token);
      telegramBotStatus.lastError = message;
      if (isFatalTelegramPollingError(err)) {
        telegramBotStatus.connected = false;
        logger.error({ error: message }, "Telegram bot polling stopped");
        recordOperationSignal("telegram", false, "Telegram polling stopped.");
        return;
      }
      logger.warn({ error: message }, "Telegram update polling failed");
      await new Promise((resolve) => setTimeout(resolve, 3000));
      continue;
    }

    for (const update of updates) {
      offset = update.update_id + 1;
      try {
        if (update.callback_query) {
          await handleTelegramCallbackQuery(token, update.callback_query);
          continue;
        }
        const message = update.message;
        if (!message?.text || !message.from || message.from.is_bot) continue;

        const pendingKey = pendingThesisKey(message.chat.id, message.from.id);
        const pendingThesis = pendingTelegramTheses.get(pendingKey);
        if (pendingThesis) {
          if (pendingThesis.expiresAt < Date.now()) {
            pendingTelegramTheses.delete(pendingKey);
          } else {
            const thesisText = message.text.trim();
            if (thesisText.length > 0 && !thesisText.startsWith("/")) {
              pendingTelegramTheses.delete(pendingKey);
              try {
                const ctx = getTelegramCommandContext(message);
                const [tokenMeta] = await db
                  .select({
                    symbol: callsTable.symbol,
                    name: callsTable.name,
                    mint: callsTable.mint,
                  })
                  .from(callsTable)
                  .where(eq(callsTable.mint, pendingThesis.mint))
                  .limit(1);
                const parentMessageId = `telegram:${message.chat.id}:${pendingThesis.mint}`;
                const guildId = ctx.guildId ?? `telegram:${message.chat.id}`;
                await upsertCallThesis({
                  callId: pendingThesis.callId ?? null,
                  guildId,
                  channelId: ctx.channelId ?? `telegram:${message.chat.id}`,
                  parentMessageId,
                  mint: pendingThesis.mint,
                  symbol: tokenMeta?.symbol ?? "UNKNOWN",
                  name: tokenMeta?.name ?? "Unknown",
                  discordUserId: ctx.discordUserId,
                  username: ctx.username,
                  displayName: ctx.displayName || ctx.username,
                  thesis: thesisText,
                });
                if (pendingThesis.scanMessageId !== undefined) {
                  const cardKey = telegramScanCardKey(
                    message.chat.id,
                    pendingThesis.scanMessageId,
                  );
                  const storedCard = recentTelegramScanCards.get(cardKey);
                  if (storedCard) {
                    try {
                      const theses = await loadTelegramThesisBlocks(
                        guildId,
                        pendingThesis.mint,
                        0,
                      );
                      const updatedHtml = withThesesOnTelegramScanHtml(
                        storedCard.html,
                        theses,
                      );
                      await telegramApi(token, "editMessageText", {
                        chat_id: message.chat.id,
                        message_id: pendingThesis.scanMessageId,
                        text: updatedHtml,
                        parse_mode: "HTML",
                        reply_markup: storedCard.replyMarkup,
                        link_preview_options: storedCard.imageUrl
                          ? {
                              url: storedCard.imageUrl,
                              prefer_small_media: true,
                              show_above_text: true,
                            }
                          : { is_disabled: true },
                      });
                      recentTelegramScanCards.set(cardKey, {
                        ...storedCard,
                        html: updatedHtml,
                      });
                    } catch (editErr) {
                      logger.warn(
                        { error: getSafeTelegramError(editErr, token) },
                        "Could not update Telegram scan card with thesis",
                      );
                    }
                  }
                }
                await telegramApi(token, "sendMessage", {
                  chat_id: message.chat.id,
                  text: "Thesis saved.",
                  reply_parameters: message.message_id
                    ? { message_id: message.message_id }
                    : undefined,
                });
              } catch (err) {
                logger.warn(
                  { error: getSafeTelegramError(err, token) },
                  "Telegram thesis save failed",
                );
                await safeSendTelegramMessage(
                  token,
                  {
                    chat_id: message.chat.id,
                    text: "Could not save that thesis. Try again.",
                  },
                  "Could not send Telegram thesis error reply",
                );
              }
              continue;
            }
          }
        }

        const input = routePrivateTelegramWalletReply(
          message.text,
          message.chat.type,
        );
        const isCommand = input.startsWith("/");
        const hasAddress = extractSolanaAddresses(input).length > 0;
        if (!isCommand && !hasAddress) continue;

        try {
          const commandName = input.split(/\s/, 1)[0]?.toLowerCase();
          if (isGroupPayoutWalletCommand(commandName, message.chat.type)) {
            await telegramApi(token, "sendMessage", {
              chat_id: message.chat.id,
              text: "For privacy, set your payout wallet in a private chat with the bot. Open the bot and send /wallet <Solana address>. Never post a payout address in a group.",
            });
            continue;
          }
          const result = await executeDiscordCommand(
            input,
            getTelegramCommandContext(message),
          );
          const text = formatTelegramResult(result);
          if (result.command === "callstatus") {
            await deliverPrivateCallStatus(message, text, (payload) => telegramApi(token, "sendMessage", payload));
            continue;
          }
          if (result.imageAttachment) {
            let photoSent = false;
            try {
              const replyMarkup =
                result.command === "pnl"
                  ? createPnlShareMarkup(result.xShareUrl)
                  : undefined;
              await telegramSendPhoto(
                token,
                message.chat.id,
                result.imageAttachment,
                undefined,
                replyMarkup ? { replyMarkup } : undefined,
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
                parse_mode: "HTML",
                disable_web_page_preview: true,
              });
            }
          } else if (result.scan) {
            const callId =
              typeof result.data?.callId === "number"
                ? result.data.callId
                : undefined;
            const scanId =
              typeof result.data?.scanId === "number"
                ? result.data.scanId
                : undefined;
            const telegramCtx = getTelegramCommandContext(message);
            const theses = await loadTelegramThesisBlocks(
              telegramCtx.guildId,
              result.scan.mint,
              0,
            );
            const scanMessage = formatTelegramScanResult(result.scan, {
              scanCard: result.scanCard,
              firstCallText: result.scanCard ? undefined : result.embed?.footerText,
              theses,
              actions:
                callId !== undefined && scanId !== undefined
                  ? { callId, scanId }
                  : undefined,
            });
            await deliverTelegramScanResult(
              scanMessage,
              message.message_id,
              async (text, replyMarkup, replyToMessageId, linkPreviewUrl) => {
                const sent = await telegramApi<TelegramMessage>(
                  token,
                  "sendMessage",
                  {
                    chat_id: message.chat.id,
                    text,
                    parse_mode: "HTML",
                    reply_markup: replyMarkup,
                    link_preview_options: linkPreviewUrl
                      ? {
                          url: linkPreviewUrl,
                          prefer_small_media: true,
                          show_above_text: true,
                        }
                      : { is_disabled: true },
                    ...(replyToMessageId !== undefined
                      ? {
                          reply_parameters: {
                            message_id: replyToMessageId,
                          },
                        }
                      : {}),
                  },
                );
                rememberTelegramScanCard(message.chat.id, sent.message_id, {
                  html: text,
                  replyMarkup,
                  imageUrl: linkPreviewUrl ?? null,
                });
              },
            );
          } else {
            await telegramApi(token, "sendMessage", {
              chat_id: message.chat.id,
              text,
              parse_mode: "HTML",
              disable_web_page_preview: true,
            });
          }
        } catch (err) {
          const errorMessage = getSafeTelegramError(err, token);
          logger.warn({ error: errorMessage }, "Telegram bot command failed");
          await safeSendTelegramMessage(
            token,
            {
              chat_id: message.chat.id,
              text: `Unable to run that command: ${errorMessage}`,
            },
            "Could not send Telegram command error reply",
          );
        }
      } catch (updateErr) {
        logger.warn(
          { error: getSafeTelegramError(updateErr, token), updateId: update.update_id },
          "Telegram update handling failed; continuing polling",
        );
      }
    }
  }
}
