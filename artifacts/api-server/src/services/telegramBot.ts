import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";
import { db } from "@workspace/db";
import { callersTable, tokenScansTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import {
  canDismissScan,
  deleteDismissedScanHistoryEntry,
  executeDiscordCommand,
  SCAN_DISMISS_WINDOW_MS,
} from "./discordBot";
import { getOrCreateCallerGroupProfile } from "./callerGroupService";
import { syncCallerEligibility } from "./certificationEngine";
import {
  extractSolanaAddresses,
  type LiveTokenAnalytics,
} from "./solanaScanner";
import { normalizeTokenImageUrl } from "./pnlCard";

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
  caption?: string;
  message_id?: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
}

interface TelegramChatInfo {
  id: number;
  type: string;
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

interface PendingTelegramRelayTest {
  sourceChatId: number;
  sourceMessageId: number;
  targetChatId: number;
  timeout: ReturnType<typeof setTimeout>;
}

const pendingTelegramRelayTests = new Map<number, PendingTelegramRelayTest>();
let telegramBotUserId: number | null = null;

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

export function parseTelegramRelayTargetChatId(
  value: string | undefined,
): number | null {
  if (!value?.trim()) return null;
  const chatId = Number(value.trim());
  return Number.isSafeInteger(chatId) && chatId !== 0 ? chatId : null;
}

export function isTelegramRelaySourceChat(
  chatId: number,
  chatType: string,
  configuredChatId = process.env["TELEGRAM_RELAY_SOURCE_CHAT_ID"],
): boolean {
  if (chatType !== "group" && chatType !== "supergroup") return false;
  return parseTelegramRelayTargetChatId(configuredChatId) === chatId;
}

export function isTelegramRelayIdCommand(input: string): boolean {
  return normalizeTelegramCommand(input.trim()).toLowerCase() === "/relayid";
}

export function formatTelegramRelayIdReply(
  chatId: number,
  userId: number | undefined,
): string {
  return [
    `Chat ID: ${chatId}`,
    ...(userId ? [`Your Telegram ID: ${userId}`] : []),
  ].join("\n");
}

export function isGroupPayoutWalletCommand(
  commandName: string | undefined,
  chatType: string,
): boolean {
  return commandName === "/wallet" && chatType !== "private";
}

export function routePrivateTelegramWalletReply(
  input: string,
  chatType: string,
): string {
  const trimmed = input.trim();
  if (chatType !== "private" || trimmed.startsWith("/")) {
    return normalizeTelegramCommand(trimmed);
  }
  const addresses = extractSolanaAddresses(trimmed);
  return addresses.length === 1 && addresses[0] === trimmed
    ? `/wallet ${trimmed}`
    : trimmed;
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

type TelegramInlineKeyboard = {
  inline_keyboard: Array<
    Array<{ text: string; url?: string; callback_data?: string }>
  >;
};

export interface TelegramScanMessage {
  text: string;
  imageUrl: string | null;
  replyMarkup: TelegramInlineKeyboard;
}

export function formatTelegramScanResult(
  scan: LiveTokenAnalytics,
  firstCallText?: string,
  dismissal?: { scanId: number; callId: number },
): TelegramScanMessage {
  const priceChange = `${scan.priceChange24h > 0 ? "+" : ""}${scan.priceChange24h.toFixed(1)}%`;
  const pumpProgress =
    scan.isPumpFun && scan.solanaTrackerMetrics?.pumpCurvePct !== null &&
    scan.solanaTrackerMetrics?.pumpCurvePct !== undefined
      ? `🧪 Pump @ ${scan.solanaTrackerMetrics.pumpCurvePct.toFixed(0)}%`
      : null;
  const tokenAge = formatTelegramAge(scan.tokenCreatedAt ?? scan.pairCreatedAt);
  const holderCount = scan.solanaTrackerMetrics?.holderCount;
  const socialLinks = [
    { label: "X", url: scan.links.twitter },
    { label: "Web", url: scan.links.website },
    { label: "Telegram", url: scan.links.telegram },
  ]
    .map((link) => ({ ...link, url: toSafeTelegramUrl(link.url) }))
    .filter((link): link is { label: string; url: string } => Boolean(link.url));

  const stats = [
    `├ Price: <b>${escapeTelegramHtml(formatTelegramUsd(scan.priceUsd))}</b> (${priceChange})`,
    `├ MC: <b>${escapeTelegramHtml(formatTelegramUsd(scan.marketCapUsd))}</b>${scan.fdvUsd !== null ? ` · FDV: <b>${escapeTelegramHtml(formatTelegramUsd(scan.fdvUsd))}</b>` : ""}`,
    `├ Vol 24h: <b>${escapeTelegramHtml(formatTelegramUsd(scan.volume24hUsd))}</b> · LP: <b>${escapeTelegramHtml(formatTelegramUsd(scan.liquidityUsd))}</b>`,
    `└ 1H: <b>${scan.priceChange1h > 0 ? "+" : ""}${scan.priceChange1h.toFixed(1)}%</b> · 5M: <b>${scan.priceChange5m > 0 ? "+" : ""}${scan.priceChange5m.toFixed(1)}%</b>`,
  ];

  const metrics = scan.solanaTrackerMetrics;
  const security = [
    `├ Risk: <b>${escapeTelegramHtml(scan.riskLevel.toUpperCase())}</b>${scan.riskScore !== null ? ` · Score ${scan.riskScore}` : ""}`,
    scan.top10HolderPct !== null
      ? `├ Top 10: <b>${scan.top10HolderPct.toFixed(1)}%</b>`
      : null,
    scan.mintAuthorityRevoked !== null || scan.freezeAuthorityRevoked !== null
      ? `├ Authorities: Mint ${formatTelegramAuthority(scan.mintAuthorityRevoked)} · Freeze ${formatTelegramAuthority(scan.freezeAuthorityRevoked)}`
      : null,
    scan.lpBurnedPct !== null
      ? `├ LP burned: <b>${scan.lpBurnedPct.toFixed(1)}%</b>`
      : null,
    metrics?.devPercentage !== null && metrics?.devPercentage !== undefined
      ? `├ Dev: <b>${metrics.devPercentage.toFixed(1)}%</b>`
      : null,
    metrics?.bundlers?.count !== null && metrics?.bundlers?.count !== undefined
      ? `├ Bundlers: <b>${metrics.bundlers.count}</b>${metrics.bundlers.percentage !== null ? ` (${metrics.bundlers.percentage.toFixed(1)}%)` : ""}`
      : null,
    metrics?.freshWallets?.count !== null && metrics?.freshWallets?.count !== undefined
      ? `└ Fresh wallets: <b>${metrics.freshWallets.count}</b>${metrics.freshWallets.percentage !== null ? ` (${metrics.freshWallets.percentage.toFixed(1)}%)` : ""}`
      : null,
  ].filter((line): line is string => Boolean(line));

  const meta = [
    pumpProgress,
    tokenAge ? `🌱 ${tokenAge}` : null,
    holderCount !== null && holderCount !== undefined
      ? `👁 ${formatTelegramCount(holderCount)} holders`
      : null,
  ].filter(Boolean).join(" · ");

  const sections = [
    `<b>🆕 ${escapeTelegramHtml(scan.name)} ($${escapeTelegramHtml(scan.symbol)})</b>`,
    meta,
    `<b>📊 Stats</b>\n${stats.join("\n")}`,
    security.length > 0 ? `<b>🔒 Security</b>\n${security.join("\n")}` : null,
    socialLinks.length > 0
      ? `<b>🔗 Socials</b> · ${socialLinks.map((link) => `<a href="${escapeTelegramHtml(link.url)}">${link.label}</a>`).join(" · ")}`
      : null,
    `<code>${escapeTelegramHtml(scan.mint)}</code>`,
    firstCallText
      ? `🔥 ${escapeTelegramHtml(firstCallText.replace(/^🏆\s*/, ""))}`
      : null,
  ].filter((section): section is string => Boolean(section));

  const inlineKeyboard: TelegramInlineKeyboard["inline_keyboard"] = [
    [
      { text: "📈 Chart", url: scan.links.dexscreener },
      { text: "🧪 Pump.fun", url: scan.links.pumpfun },
    ],
    [
      { text: "🛡 RugCheck", url: scan.links.rugcheck },
      { text: "🔎 Solscan", url: scan.links.solscan },
    ],
  ];
  if (dismissal) {
    inlineKeyboard.push([
      {
        text: "❌",
        callback_data: `dismiss:${dismissal.scanId}:${dismissal.callId}`,
      },
    ]);
  }

  return {
    text: sections.join("\n\n").slice(0, 3900),
    imageUrl: scan.imageUrl
      ? (normalizeTokenImageUrl(scan.imageUrl)?.href ?? null)
      : null,
    replyMarkup: { inline_keyboard: inlineKeyboard },
  };
}

function escapeTelegramHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatTelegramUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "N/A";
  }
  const absolute = Math.abs(value);
  if (absolute >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (absolute >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  if (absolute >= 1) return `$${value.toFixed(2)}`;
  return `$${Number(value.toPrecision(3)).toString()}`;
}

function formatTelegramCount(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}

function formatTelegramAge(value: string | null | undefined): string | null {
  if (!value) return null;
  const milliseconds = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return null;
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function formatTelegramAuthority(revoked: boolean | null): string {
  if (revoked === null) return "Unknown";
  return revoked ? "Revoked" : "Active";
}

function toSafeTelegramUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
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
  image: Buffer,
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
    text: `🎉 Congratulations ${callerTag}, you've been monetized!\n\nTo link your payout wallet, reply in this private chat with just the Solana address you want future earnings sent to. The bot will confirm with a masked address. Never share your seed phrase or private key. Payouts are sent manually after admin confirmation.`,
  });
  try {
    await telegramSendPhoto(
      token,
      chatId,
      { fileName: "scanny-monetized.png", data: image },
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
  image: Buffer,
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
  try {
    await telegramSendPhoto(
      token,
      chatId,
      { fileName: "scanny-monetized.png", data: image },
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

export async function startTelegramBotIfConfigured(): Promise<void> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  if (!token) {
    telegramBotUserId = null;
    for (const pending of pendingTelegramRelayTests.values()) {
      clearTimeout(pending.timeout);
    }
    pendingTelegramRelayTests.clear();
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
    telegramBotUserId = me.id;
    try {
      const botToBotEnabled = await telegramApi<boolean>(
        token,
        "setMySettings",
        { can_communicate_with_bots: true },
      );
      if (botToBotEnabled) {
        logger.info("Telegram bot-to-bot communication enabled for Scanny");
      } else {
        logger.warn("Telegram did not enable bot-to-bot communication for Scanny");
      }
    } catch (err) {
      logger.warn(
        { error: getSafeTelegramError(err, token) },
        "Could not enable Telegram bot-to-bot communication for Scanny",
      );
    }
    await validateConfiguredRelayChat(
      token,
      "source",
      process.env["TELEGRAM_RELAY_SOURCE_CHAT_ID"],
    );
    await validateConfiguredRelayChat(
      token,
      "Phanes target",
      process.env["TELEGRAM_PHANES_CHAT_ID"],
    );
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
    { fileName: "scanny-payment-card.png", data: image },
    message,
  );
}

function getSafeTelegramError(err: unknown, token: string): string {
  const message = err instanceof Error ? err.message : String(err);
  return message
    .replaceAll(token, "[redacted]")
    .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]");
}

async function validateConfiguredRelayChat(
  token: string,
  role: "source" | "Phanes target",
  rawChatId: string | undefined,
): Promise<void> {
  const chatId = parseTelegramRelayTargetChatId(rawChatId);
  if (!chatId) {
    logger.warn(
      { relayRole: role },
      "Telegram relay chat ID is missing or invalid",
    );
    return;
  }

  try {
    const chat = await telegramApi<TelegramChatInfo>(token, "getChat", {
      chat_id: chatId,
    });
    const isGroup = chat.type === "group" || chat.type === "supergroup";
    logger.info(
      { relayRole: role, chatType: chat.type, isGroup },
      isGroup
        ? "Telegram relay group resolved"
        : "Telegram relay chat is not a group",
    );
  } catch (err) {
    logger.warn(
      {
        relayRole: role,
        error: getSafeTelegramError(err, token),
      },
      "Telegram relay chat could not be resolved",
    );
  }
}

async function beginTelegramRelayTest(
  token: string,
  sourceChatId: number,
  sourceMessageId: number,
  mint: string,
): Promise<void> {
  const targetChatId = parseTelegramRelayTargetChatId(
    process.env["TELEGRAM_PHANES_CHAT_ID"],
  );
  if (!targetChatId) {
    await telegramApi(token, "sendMessage", {
      chat_id: sourceChatId,
      text: "The Phanes group isn't configured for relaying yet.",
      reply_parameters: { message_id: sourceMessageId },
    });
    return;
  }
  const targetChat = await telegramApi<TelegramChatInfo>(token, "getChat", {
    chat_id: targetChatId,
  });
  if (targetChat.type !== "group" && targetChat.type !== "supergroup") {
    throw new Error("The configured Phanes chat ID is not a group; no CA was sent.");
  }

  if (pendingTelegramRelayTests.has(targetChatId)) {
    await telegramApi(token, "sendMessage", {
      chat_id: sourceChatId,
      text: "A Phanes relay test is already waiting for a reply. Try again after it finishes.",
      reply_parameters: { message_id: sourceMessageId },
    });
    return;
  }

  const pending: PendingTelegramRelayTest = {
    sourceChatId,
    sourceMessageId,
    targetChatId,
    timeout: setTimeout(() => {
      if (pendingTelegramRelayTests.get(targetChatId) !== pending) return;
      pendingTelegramRelayTests.delete(targetChatId);
      logger.warn("Phanes did not reply to relayed CA within the timeout");
      void telegramApi(token, "sendMessage", {
        chat_id: sourceChatId,
        text: "Phanes didn't reply to the relay test. Check that Scanny and Phanes are in the group and Bot-to-Bot Communication Mode is enabled.",
        reply_parameters: { message_id: sourceMessageId },
      }).catch((err: unknown) => {
        logger.warn(
          { error: getSafeTelegramError(err, token) },
          "Could not send Telegram relay timeout notice",
        );
      });
    }, 45_000),
  };
  pendingTelegramRelayTests.set(targetChatId, pending);

  try {
    const phanesUsername = process.env["TELEGRAM_PHANES_BOT_USERNAME"]
      ?.trim()
      .replace(/^@/, "");
    const text = phanesUsername ? `${mint} @${phanesUsername}` : mint;
    await telegramApi(token, "sendMessage", {
      chat_id: targetChatId,
      text,
      disable_web_page_preview: true,
    });
    logger.info(
      { phanesMentionIncluded: Boolean(phanesUsername) },
      "CA forwarded to Phanes group",
    );
    await telegramApi(token, "sendMessage", {
      chat_id: sourceChatId,
      text: "CA sent to Phanes. I’ll copy its first reply back here.",
      reply_parameters: { message_id: sourceMessageId },
    });
  } catch (err) {
    clearTimeout(pending.timeout);
    pendingTelegramRelayTests.delete(targetChatId);
    throw err;
  }
}

async function relayPhanesReplyToSource(
  token: string,
  message: TelegramMessage,
): Promise<void> {
  const pending = pendingTelegramRelayTests.get(message.chat.id);
  if (!pending || !message.from?.is_bot || !message.message_id) return;
  if (telegramBotUserId !== null && message.from.id === telegramBotUserId) return;

  const configuredPhanesUsername = process.env["TELEGRAM_PHANES_BOT_USERNAME"]
    ?.trim()
    .replace(/^@/, "")
    .toLowerCase();
  if (
    configuredPhanesUsername &&
    message.from.username?.toLowerCase() !== configuredPhanesUsername
  ) {
    return;
  }

  logger.info("Phanes replied to relayed CA; forwarding response");
  clearTimeout(pending.timeout);
  pendingTelegramRelayTests.delete(message.chat.id);

  try {
    await telegramApi(token, "copyMessage", {
      chat_id: pending.sourceChatId,
      from_chat_id: pending.targetChatId,
      message_id: message.message_id,
      reply_parameters: { message_id: pending.sourceMessageId },
    });
  } catch (err) {
    logger.warn(
      { error: getSafeTelegramError(err, token) },
      "Could not copy Phanes relay result to the requester",
    );
    const replyText = message.text ?? message.caption;
    await telegramApi(token, "sendMessage", {
      chat_id: pending.sourceChatId,
      text: replyText
        ? `Phanes replied, but Telegram could not copy its message:\n\n${replyText.slice(0, 3500)}`
        : "Phanes replied with a message Telegram would not let me copy.",
      disable_web_page_preview: true,
      reply_parameters: { message_id: pending.sourceMessageId },
    });
  }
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

async function pollTelegramUpdates(token: string): Promise<void> {
  let offset = 0;

  while (telegramBotStatus.connected) {
    try {
      const updates = await telegramApi<TelegramUpdate[]>(token, "getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message", "callback_query"],
      });

      for (const update of updates) {
        offset = update.update_id + 1;
        if (update.callback_query) {
          await handleTelegramScanDismiss(token, update.callback_query);
          continue;
        }
        const message = update.message;
        if (!message) continue;
        if (message.from?.is_bot) {
          await relayPhanesReplyToSource(token, message);
          continue;
        }
        if (!message.text || !message.from) continue;

        if (isTelegramRelayIdCommand(message.text)) {
          await telegramApi(token, "sendMessage", {
            chat_id: message.chat.id,
            text: formatTelegramRelayIdReply(
              message.chat.id,
              message.chat.type === "private" ? message.from.id : undefined,
            ),
          });
          continue;
        }

        const addresses = extractSolanaAddresses(message.text);
        const isRelaySource = isTelegramRelaySourceChat(
          message.chat.id,
          message.chat.type,
        );
        if (addresses.length > 0 && message.chat.type !== "private") {
          logger.info(
            { chatType: message.chat.type, relaySourceMatched: isRelaySource },
            "Telegram group CA received",
          );
        }

        if (isRelaySource) {
          const mint = addresses[0];
          if (mint && message.message_id) {
            try {
              await beginTelegramRelayTest(
                token,
                message.chat.id,
                message.message_id,
                mint,
              );
            } catch (err) {
              const errorMessage = getSafeTelegramError(err, token);
              logger.warn(
                { error: errorMessage },
                "Could not start Telegram group relay",
              );
              await telegramApi(token, "sendMessage", {
                chat_id: message.chat.id,
                text: `Could not send the CA to Phanes: ${errorMessage}`,
                reply_parameters: { message_id: message.message_id },
              });
            }
            continue;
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
          } else if (result.scan) {
            const callId =
              typeof result.data?.callId === "number"
                ? result.data.callId
                : undefined;
            const scanId =
              typeof result.data?.scanId === "number"
                ? result.data.scanId
                : undefined;
            const scanMessage = formatTelegramScanResult(
              result.scan,
              result.embed?.footerText,
              callId !== undefined && scanId !== undefined
                ? { callId, scanId }
                : undefined,
            );
            const keyboard = scanMessage.replyMarkup;
            await deliverTelegramScanResult(
              scanMessage,
              message.message_id,
              (text, replyMarkup, replyToMessageId, linkPreviewUrl) =>
                telegramApi(token, "sendMessage", {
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
                }),
            );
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
          recordOperationSignal("telegram", false, "Telegram polling stopped.");
        return;
      }
      logger.warn({ error: message }, "Telegram update polling failed");
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}
