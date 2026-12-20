import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  Partials,
  GatewayIntentBits,
  EmbedBuilder,
  escapeMarkdown,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  MessageFlags,
  REST,
  Routes,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Message,
  type ModalSubmitInteraction,
} from "discord.js";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callersTable,
  callsTable,
  tokenScansTable,
} from "@workspace/db/schema";
import { and, asc, desc, eq, gte, lte, sql } from "drizzle-orm";
import {
  getOrCreateCallerGroupProfile,
  type GroupCaller,
} from "./callerGroupService";
import {
  buildScannerEmbed,
  extractSolanaAddresses,
  formatCompactUsd,
  formatPct,
  isValidSolanaAddress,
  scanSolanaTokenLive,
  type LiveTokenAnalytics,
  type ScannerEmbedPayload,
} from "./solanaScanner";
import {
  getFullLeaderboard,
  syncCallerEligibility,
} from "./certificationEngine";
import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";
import { generatePnlCardImage } from "./pnlCard";
import {
  getPeakMarketCapWithinInterval,
  getPnlMarketCapCandles,
} from "./marketChart";
import {
  getCallThesisForUser,
  listLatestCallThesesForCoin,
  updateCallThesisPublicMessage,
  upsertCallThesis,
} from "./callThesisService";
import { FEE_COLLECTION_SOLSCAN_URL } from "./treasuryConstants";
import { getAttributedTelegramAvatarDataUri } from "./telegramAvatar";

export interface BotCommandContext {
  discordUserId: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  callerAvatarDataUri?: string;
  channelId?: string;
  guildId?: string;
}

export interface BotCommandResult {
  command: string;
  content?: string;
  ephemeral?: boolean;
  embed?: ScannerEmbedPayload;
  scan?: LiveTokenAnalytics;
  imageAttachment?: { fileName: string; data: Buffer };
  data?: Record<string, unknown>;
}

let activeDiscordClient: Client | null = null;
export const SCAN_DISMISS_WINDOW_MS = 15_000;

export interface DiscordRelayPayload {
  content: string;
  embeds: Array<{
    author?: string;
    title?: string;
    description?: string;
    url?: string;
    fields: Array<{ name: string; value: string }>;
    footer?: string;
    imageUrl?: string;
    thumbnailUrl?: string;
  }>;
  attachmentUrls: string[];
}

export function buildPhanesDiscordScanCommand(mint: string): string {
  return `/scan ${mint}`;
}

interface PendingPhanesDiscordRelay {
  phanesBotId: string;
  onReply: (reply: DiscordRelayPayload) => Promise<void>;
  onTimeout: () => Promise<void>;
  timeout: ReturnType<typeof setTimeout>;
}

const pendingPhanesDiscordRelays = new Map<string, PendingPhanesDiscordRelay>();

const PHANES_DISCORD_RELAY_TIMEOUT_MS = 45_000;

export async function sendPhanesDiscordRelay(options: {
  channelId: string;
  phanesBotId: string;
  mint: string;
  onReply: (reply: DiscordRelayPayload) => Promise<void>;
  onTimeout: () => Promise<void>;
}): Promise<void> {
  const client = activeDiscordClient;
  if (!client?.isReady()) {
    throw new Error("Scanny's Discord bot is not connected.");
  }

  const channel = await client.channels.fetch(options.channelId);
  if (!channel || !channel.isTextBased() || !("send" in channel)) {
    throw new Error("The configured Phanes Discord channel cannot receive messages.");
  }
  if (pendingPhanesDiscordRelays.has(options.channelId)) {
    throw new Error("A Phanes Discord relay is already waiting for a reply.");
  }

  const pending: PendingPhanesDiscordRelay = {
    phanesBotId: options.phanesBotId,
    onReply: options.onReply,
    onTimeout: options.onTimeout,
    timeout: setTimeout(() => {
      if (pendingPhanesDiscordRelays.get(options.channelId) !== pending) return;
      pendingPhanesDiscordRelays.delete(options.channelId);
      logger.warn("Phanes did not reply to the Discord relay within the timeout");
      void pending.onTimeout().catch((err: unknown) => {
        logger.warn({ err }, "Could not send the Discord relay timeout notice");
      });
    }, PHANES_DISCORD_RELAY_TIMEOUT_MS),
  };
  pendingPhanesDiscordRelays.set(options.channelId, pending);

  try {
    const sendable = channel as unknown as {
      send: (content: string) => Promise<Message>;
    };
    await sendable.send(buildPhanesDiscordScanCommand(options.mint));
    logger.info("CA forwarded to Phanes in Discord");
  } catch (err) {
    clearTimeout(pending.timeout);
    pendingPhanesDiscordRelays.delete(options.channelId);
    throw err;
  }
}

async function handlePhanesDiscordRelayReply(message: Message): Promise<void> {
  const pending = pendingPhanesDiscordRelays.get(message.channelId);
  if (!pending || message.author.id !== pending.phanesBotId) return;

  clearTimeout(pending.timeout);
  pendingPhanesDiscordRelays.delete(message.channelId);

  const reply: DiscordRelayPayload = {
    content: message.content,
    embeds: message.embeds.map((embed) => ({
      ...(embed.author?.name ? { author: embed.author.name } : {}),
      ...(embed.title ? { title: embed.title } : {}),
      ...(embed.description ? { description: embed.description } : {}),
      ...(embed.url ? { url: embed.url } : {}),
      fields: embed.fields.map((field) => ({
        name: field.name,
        value: field.value,
      })),
      ...(embed.footer?.text ? { footer: embed.footer.text } : {}),
      ...(embed.image?.url ? { imageUrl: embed.image.url } : {}),
      ...(embed.thumbnail?.url
        ? { thumbnailUrl: embed.thumbnail.url }
        : {}),
    })),
    attachmentUrls: [...message.attachments.values()].map(
      (attachment) => attachment.url,
    ),
  };

  logger.info("Phanes replied to the Discord relay");
  try {
    await pending.onReply(reply);
  } catch (err) {
    logger.error({ err }, "Could not return Phanes's Discord reply to Telegram");
  }
}

async function validateConfiguredPhanesDiscordChannel(
  client: Client,
): Promise<void> {
  const channelId = process.env["PHANES_DISCORD_CHANNEL_ID"]?.trim();
  const phanesBotId = process.env["PHANES_DISCORD_BOT_ID"]?.trim();
  if (!channelId || !/^\d{17,20}$/.test(channelId)) {
    logger.warn("Phanes Discord relay channel ID is missing or invalid");
    return;
  }
  if (!phanesBotId || !/^\d{17,20}$/.test(phanesBotId)) {
    logger.warn("Phanes Discord bot ID is missing or invalid");
  }

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased() || !("send" in channel)) {
      logger.warn("Phanes Discord relay target is not a sendable text channel");
      return;
    }
    logger.info(
      { phanesBotIdConfigured: Boolean(phanesBotId) },
      "Phanes Discord relay channel resolved",
    );
  } catch (err) {
    logger.warn({ err }, "Could not resolve Phanes Discord relay channel");
  }
}

export function canDismissScan(
  messageCreatedAt: number,
  now = Date.now(),
): boolean {
  const ageMs = now - messageCreatedAt;
  return ageMs >= 0 && ageMs <= SCAN_DISMISS_WINDOW_MS;
}

async function fetchDiscordAvatarUrl(
  discordUserId: string,
): Promise<string | null> {
  if (!activeDiscordClient || discordUserId.startsWith("telegram:")) return null;
  try {
    const user =
      activeDiscordClient.users.cache.get(discordUserId) ??
      (await activeDiscordClient.users.fetch(discordUserId));
    return user.displayAvatarURL({ size: 64 });
  } catch {
    return null;
  }
}

async function fetchDiscordUserProfile(
  discordUserId: string,
): Promise<{ username: string; displayName: string; avatarUrl: string } | null> {
  if (!activeDiscordClient || discordUserId.startsWith("telegram:")) return null;
  try {
    const user =
      activeDiscordClient.users.cache.get(discordUserId) ??
      (await activeDiscordClient.users.fetch(discordUserId));
    return {
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.displayAvatarURL({ size: 64 }),
    };
  } catch {
    return null;
  }
}

function buildDiscordScanHeading(scan: LiveTokenAnalytics): string {
  return `🆕 💊 **${scan.name.toUpperCase()} - $${scan.symbol.toUpperCase()}**`;
}

export function isPrivateSlashCommand(commandName: string): boolean {
  return commandName === "wallet";
}

export function maskPayoutWalletAddress(address: string): string {
  if (address.length <= 8) return `${address.slice(0, 2)}…`;
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

export function parsePrivateWalletReply(content: string): string | null {
  const input = content.trim();
  const commandMatch = /^\/wallet(?:\s+(.+))?$/i.exec(input);
  const address = commandMatch ? commandMatch[1]?.trim() : input;
  return address && isValidSolanaAddress(address) ? address : null;
}

export function calculateCallPnl(
  entryPriceUsd: number,
  currentPriceUsd: number,
  previousAthMultiplier: number,
): { currentMultiplier: number; athMultiplier: number; netReturnPct: number } | null {
  if (
    !Number.isFinite(entryPriceUsd) ||
    !Number.isFinite(currentPriceUsd) ||
    !Number.isFinite(previousAthMultiplier) ||
    entryPriceUsd <= 0 ||
    currentPriceUsd <= 0 ||
    previousAthMultiplier <= 0
  ) {
    return null;
  }

  const currentMultiplier = currentPriceUsd / entryPriceUsd;
  return {
    currentMultiplier,
    athMultiplier: Math.max(previousAthMultiplier, currentMultiplier),
    netReturnPct: (currentMultiplier - 1) * 100,
  };
}

export function formatCallAge(durationMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (!days && !hours) parts.push(`${minutes}m`);
  return parts.join(", ");
}

export function formatCopyCaReply(mint: string): string {
  return mint;
}

const scanGuildIdExpr = sql<string | null>`coalesce(${tokenScansTable.guildId}, ${tokenScansTable.rawSnapshot}->'_botContext'->>'guildId', ${tokenScansTable.rawSnapshot}->'_botAttribution'->>'guildId')`;

function resolveGroupId(ctx: Pick<BotCommandContext, "guildId">): string {
  return ctx.guildId || "default-guild";
}

function isPrivateGroupId(guildId: string): boolean {
  return (
    guildId.startsWith("discord-dm:") ||
    guildId.startsWith("telegram-private")
  );
}

async function getOrCreateCaller(ctx: BotCommandContext): Promise<GroupCaller> {
  const guildId = resolveGroupId(ctx);
  const existing = await db
    .select()
    .from(callersTable)
    .where(eq(callersTable.discordUserId, ctx.discordUserId))
    .limit(1);
  let identity = existing[0];
  if (!identity) {
    const [created] = await db
      .insert(callersTable)
      .values({
        discordUserId: ctx.discordUserId,
        username: ctx.username,
        displayName: ctx.displayName || ctx.username,
        avatarUrl: ctx.avatarUrl ?? null,
        guildId,
        certificationStatus: "unqualified",
      })
      .returning();
    identity = created!;
  } else {
    const nextDisplayName = ctx.displayName || ctx.username;
    const nextAvatarUrl = ctx.avatarUrl ?? identity.avatarUrl;
    if (
      identity.username !== ctx.username ||
      identity.displayName !== nextDisplayName ||
      identity.avatarUrl !== nextAvatarUrl
    ) {
      const [updated] = await db
        .update(callersTable)
        .set({
          username: ctx.username,
          displayName: nextDisplayName,
          avatarUrl: nextAvatarUrl,
          updatedAt: new Date(),
        })
        .where(eq(callersTable.id, identity.id))
        .returning();
      if (updated) identity = updated;
    }
  }

  return getOrCreateCallerGroupProfile(identity, guildId);
}

async function saveTokenScanSnapshot(
  scan: LiveTokenAnalytics,
  ctx: BotCommandContext,
  options?: { chatCaAttribution?: boolean },
): Promise<number> {
  const guildId = resolveGroupId(ctx);
  const botContext = {
    guildId,
    discordUserId: ctx.discordUserId,
    username: ctx.username,
    displayName: ctx.displayName,
    avatarUrl: ctx.avatarUrl ?? null,
  };
  const botAttribution = options?.chatCaAttribution
    ? {
        kind: "chat-ca",
        guildId,
        username: ctx.username,
        displayName: ctx.displayName || ctx.username,
        avatarUrl: ctx.avatarUrl ?? null,
      }
    : undefined;
  const [savedScan] = await db.insert(tokenScansTable).values({
    mint: scan.mint,
    symbol: scan.symbol,
    name: scan.name,
    pairAddress: scan.pairAddress,
    dexId: scan.dexId,
    priceUsd: scan.priceUsd,
    marketCapUsd: scan.marketCapUsd,
    fdvUsd: scan.fdvUsd,
    liquidityUsd: scan.liquidityUsd,
    volume5mUsd: scan.volume5mUsd,
    volume1hUsd: scan.volume1hUsd,
    volume6hUsd: scan.volume6hUsd,
    volume24hUsd: scan.volume24hUsd,
    priceChange5m: scan.priceChange5m,
    priceChange1h: scan.priceChange1h,
    priceChange6h: scan.priceChange6h,
    priceChange24h: scan.priceChange24h,
    buys24h: scan.buys24h,
    sells24h: scan.sells24h,
    top10HolderPct: scan.top10HolderPct,
    riskScore: scan.riskScore,
    riskLevel: scan.riskLevel,
    riskFlags: scan.riskFlags,
    mintAuthorityRevoked: scan.mintAuthorityRevoked,
    freezeAuthorityRevoked: scan.freezeAuthorityRevoked,
    lpBurnedPct: scan.lpBurnedPct,
    isPumpFun: scan.isPumpFun,
    pairCreatedAt: scan.pairCreatedAt ? new Date(scan.pairCreatedAt) : null,
    rawSnapshot: {
      ...(scan as unknown as Record<string, unknown>),
      _botContext: botContext,
      ...(botAttribution ? { _botAttribution: botAttribution } : {}),
    },
    guildId,
    scannedByDiscordId: ctx.discordUserId,
    channelId: ctx.channelId ?? "#scanner",
  }).returning({ id: tokenScansTable.id });
  return savedScan!.id;
}

export async function deleteDismissedScanHistoryEntry(input: {
  scanId: number;
  mint: string;
  discordUserId: string;
  channelId: string;
  callId?: number;
  messageId?: string;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [scan] = await tx
      .select({
        id: tokenScansTable.id,
        guildId: tokenScansTable.guildId,
      })
      .from(tokenScansTable)
      .where(
        and(
          eq(tokenScansTable.id, input.scanId),
          eq(tokenScansTable.mint, input.mint),
          eq(tokenScansTable.scannedByDiscordId, input.discordUserId),
          eq(tokenScansTable.channelId, input.channelId),
        ),
      )
      .limit(1);
    if (!scan) return false;

    let callToDelete:
      | {
          id: number;
          callerId: number;
          guildId: string;
          messageId: string | null;
        }
      | undefined;
    if (input.callId !== undefined) {
      if (!scan.guildId) return false;
      const [call] = await tx
        .select({
          id: callsTable.id,
          callerId: callsTable.callerId,
          guildId: callsTable.guildId,
          messageId: callsTable.messageId,
        })
        .from(callsTable)
        .innerJoin(callersTable, eq(callsTable.callerId, callersTable.id))
        .where(
          and(
            eq(callsTable.id, input.callId),
            eq(callsTable.mint, input.mint),
            eq(callsTable.guildId, scan.guildId),
            eq(callsTable.channelId, input.channelId),
            eq(callersTable.discordUserId, input.discordUserId),
          ),
        )
        .limit(1);
      if (!call || (call.messageId && call.messageId !== input.messageId)) {
        return false;
      }
      callToDelete = call;
    }

    const [deletedScan] = await tx
      .delete(tokenScansTable)
      .where(eq(tokenScansTable.id, scan.id))
      .returning({ id: tokenScansTable.id });
    if (!deletedScan) return false;

    if (callToDelete) {
      const [deletedCall] = await tx
        .delete(callsTable)
        .where(eq(callsTable.id, callToDelete.id))
        .returning({ id: callsTable.id });
      if (!deletedCall) {
        throw new Error("The matching caller record could not be removed.");
      }
    }

    return true;
  });
}

export async function getPersonalScanTracking(
  discordUserId: string,
  mint: string,
  guildId?: string,
) {
  const filters = and(
    eq(tokenScansTable.scannedByDiscordId, discordUserId),
    eq(tokenScansTable.mint, mint),
    guildId ? sql`${scanGuildIdExpr} = ${guildId}` : undefined,
  );
  const [entryScan] = await db
    .select()
    .from(tokenScansTable)
    .where(filters)
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  if (!entryScan || entryScan.priceUsd <= 0) return null;

  const [peakScan] = await db
    .select({
      priceUsd: tokenScansTable.priceUsd,
      marketCapUsd: tokenScansTable.marketCapUsd,
    })
    .from(tokenScansTable)
    .where(filters)
    .orderBy(desc(tokenScansTable.priceUsd))
    .limit(1);
  const [peakMarketCapScan] = await db
    .select({
      priceUsd: tokenScansTable.priceUsd,
      marketCapUsd: tokenScansTable.marketCapUsd,
    })
    .from(tokenScansTable)
    .where(filters)
    .orderBy(desc(tokenScansTable.marketCapUsd))
    .limit(1);
  if (!peakScan || !peakMarketCapScan) return null;
  return {
    entryScan,
    peakScan,
    peakMarketCapScan,
    bestMultiplier: Math.max(1, peakScan.priceUsd / entryScan.priceUsd),
  };
}

async function getFirstPnlCallForMint(mint: string, guildId: string) {
  const [firstCall] = await db
    .select({
      id: callsTable.id,
      callerId: callsTable.callerId,
      mint: callsTable.mint,
      entryPriceUsd: callsTable.entryPriceUsd,
      entryMarketCapUsd: callsTable.entryMarketCapUsd,
      athPriceUsd: callsTable.athPriceUsd,
      athMultiplier: callsTable.athMultiplier,
      athMarketCapUsd: callsTable.athMarketCapUsd,
      calledAt: callsTable.calledAt,
      guildId: callsTable.guildId,
      username: callersTable.username,
      displayName: callersTable.displayName,
      discordUserId: callersTable.discordUserId,
      callerAvatarUrl: callersTable.avatarUrl,
    })
    .from(callsTable)
    .innerJoin(callersTable, eq(callsTable.callerId, callersTable.id))
    .where(and(eq(callsTable.mint, mint), eq(callsTable.guildId, guildId)))
    .orderBy(asc(callsTable.calledAt), asc(callsTable.id))
    .limit(1);
  if (!firstCall) return null;

  const [callerScan] = await db
    .select({
      avatarUrl: sql<string | null>`${tokenScansTable.rawSnapshot}->'_botContext'->>'avatarUrl'`,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, mint),
        eq(tokenScansTable.scannedByDiscordId, firstCall.discordUserId),
        lte(tokenScansTable.scannedAt, firstCall.calledAt),
        sql`${scanGuildIdExpr} = ${guildId}`,
      ),
    )
    .orderBy(desc(tokenScansTable.scannedAt), desc(tokenScansTable.id))
    .limit(1);

  return {
    ...firstCall,
    avatarUrl:
      callerScan?.avatarUrl ??
      firstCall.callerAvatarUrl ??
      (await fetchDiscordAvatarUrl(firstCall.discordUserId)),
  };
}

async function getFirstPnlChatCaForMint(mint: string, guildId: string) {
  const [firstChatCa] = await db
    .select({
      priceUsd: tokenScansTable.priceUsd,
      marketCapUsd: tokenScansTable.marketCapUsd,
      scannedAt: tokenScansTable.scannedAt,
      scannedByDiscordId: tokenScansTable.scannedByDiscordId,
      username: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username', ${tokenScansTable.rawSnapshot}->'_botContext'->>'username')`,
      displayName: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'displayName', ${tokenScansTable.rawSnapshot}->'_botContext'->>'displayName', ${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username')`,
      avatarUrl: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'avatarUrl', ${tokenScansTable.rawSnapshot}->'_botContext'->>'avatarUrl')`,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
        sql`${tokenScansTable.rawSnapshot}->'_botAttribution'->>'kind' = 'chat-ca'`,
      ),
    )
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  if (!firstChatCa || firstChatCa.priceUsd <= 0) return null;

  const historyFilter = and(
    eq(tokenScansTable.mint, mint),
    sql`${scanGuildIdExpr} = ${guildId}`,
    gte(tokenScansTable.scannedAt, firstChatCa.scannedAt),
  );
  const [peakScan, peakMarketCapScan] = await Promise.all([
    db
      .select({
        priceUsd: tokenScansTable.priceUsd,
        marketCapUsd: tokenScansTable.marketCapUsd,
      })
      .from(tokenScansTable)
      .where(historyFilter)
      .orderBy(desc(tokenScansTable.priceUsd))
      .limit(1)
      .then((rows) => rows[0]),
    db
      .select({
        priceUsd: tokenScansTable.priceUsd,
        marketCapUsd: tokenScansTable.marketCapUsd,
      })
      .from(tokenScansTable)
      .where(historyFilter)
      .orderBy(desc(tokenScansTable.marketCapUsd))
      .limit(1)
      .then((rows) => rows[0]),
  ]);
  if (!peakScan || !peakMarketCapScan) return null;

  let username = firstChatCa.username;
  let displayName = firstChatCa.displayName;
  let avatarUrl = firstChatCa.avatarUrl;
  if (
    firstChatCa.scannedByDiscordId &&
    (!username || !displayName || !avatarUrl)
  ) {
    const [savedCaller] = await db
      .select({
        username: callersTable.username,
        displayName: callersTable.displayName,
        avatarUrl: callersTable.avatarUrl,
      })
      .from(callersTable)
      .where(eq(callersTable.discordUserId, firstChatCa.scannedByDiscordId))
      .limit(1);
    username ??= savedCaller?.username ?? null;
    displayName ??= savedCaller?.displayName ?? null;
    avatarUrl ??= savedCaller?.avatarUrl ?? null;
  }
  if (
    firstChatCa.scannedByDiscordId &&
    (!username || !displayName || !avatarUrl)
  ) {
    const discordProfile = await fetchDiscordUserProfile(
      firstChatCa.scannedByDiscordId,
    );
    username ??= discordProfile?.username ?? null;
    displayName ??= discordProfile?.displayName ?? null;
    avatarUrl ??= discordProfile?.avatarUrl ?? null;
  }

  const caller = username
    ? {
        username,
        displayName: displayName ?? username,
        discordUserId: firstChatCa.scannedByDiscordId,
        avatarUrl,
      }
    : null;

  return {
    caller,
    occurredAt: firstChatCa.scannedAt,
    tracking: {
      entryScan: {
        priceUsd: firstChatCa.priceUsd,
        marketCapUsd: firstChatCa.marketCapUsd,
        scannedAt: firstChatCa.scannedAt,
      },
      peakScan,
      peakMarketCapScan,
      bestMultiplier: Math.max(1, peakScan.priceUsd / firstChatCa.priceUsd),
    },
  };
}

async function getFirstPnlScanForMint(mint: string, guildId: string) {
  const [firstScan] = await db
    .select({
      priceUsd: tokenScansTable.priceUsd,
      marketCapUsd: tokenScansTable.marketCapUsd,
      scannedAt: tokenScansTable.scannedAt,
      scannedByDiscordId: tokenScansTable.scannedByDiscordId,
      username: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username', ${tokenScansTable.rawSnapshot}->'_botContext'->>'username')`,
      displayName: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botContext'->>'displayName', ${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username')`,
      avatarUrl: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'avatarUrl', ${tokenScansTable.rawSnapshot}->'_botContext'->>'avatarUrl')`,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
      ),
    )
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  if (!firstScan || firstScan.priceUsd <= 0) return null;

  const historyFilter = and(
    eq(tokenScansTable.mint, mint),
    sql`${scanGuildIdExpr} = ${guildId}`,
    gte(tokenScansTable.scannedAt, firstScan.scannedAt),
  );
  const [peakScan, peakMarketCapScan] = await Promise.all([
    db
      .select({
        priceUsd: tokenScansTable.priceUsd,
        marketCapUsd: tokenScansTable.marketCapUsd,
      })
      .from(tokenScansTable)
      .where(historyFilter)
      .orderBy(desc(tokenScansTable.priceUsd))
      .limit(1)
      .then((rows) => rows[0]),
    db
      .select({
        priceUsd: tokenScansTable.priceUsd,
        marketCapUsd: tokenScansTable.marketCapUsd,
      })
      .from(tokenScansTable)
      .where(historyFilter)
      .orderBy(desc(tokenScansTable.marketCapUsd))
      .limit(1)
      .then((rows) => rows[0]),
  ]);
  if (!peakScan || !peakMarketCapScan) return null;

  let username = firstScan.username;
  let displayName = firstScan.displayName;
  let avatarUrl = firstScan.avatarUrl;
  if (
    firstScan.scannedByDiscordId &&
    (!username || !displayName || !avatarUrl)
  ) {
    const [savedCaller] = await db
      .select({
        username: callersTable.username,
        displayName: callersTable.displayName,
        avatarUrl: callersTable.avatarUrl,
      })
      .from(callersTable)
      .where(eq(callersTable.discordUserId, firstScan.scannedByDiscordId))
      .limit(1);
    username ??= savedCaller?.username ?? null;
    displayName ??= savedCaller?.displayName ?? null;
    avatarUrl ??= savedCaller?.avatarUrl ?? null;
  }
  if (firstScan.scannedByDiscordId && (!username || !displayName || !avatarUrl)) {
    const discordProfile = await fetchDiscordUserProfile(
      firstScan.scannedByDiscordId,
    );
    username ??= discordProfile?.username ?? null;
    displayName ??= discordProfile?.displayName ?? null;
    avatarUrl ??= discordProfile?.avatarUrl ?? null;
  }

  return {
    caller: username
      ? {
          username,
          displayName: displayName ?? username,
          discordUserId: firstScan.scannedByDiscordId,
          avatarUrl,
        }
      : null,
    tracking: {
      entryScan: {
        priceUsd: firstScan.priceUsd,
        marketCapUsd: firstScan.marketCapUsd,
        scannedAt: firstScan.scannedAt,
      },
      peakScan,
      peakMarketCapScan,
      bestMultiplier: Math.max(1, peakScan.priceUsd / firstScan.priceUsd),
    },
  };
}

interface CallPerformanceLine {
  username: string;
  avatarUrl?: string | null;
  entryMarketCapUsd: number;
  callAge: string;
  currentMultiplier: number;
  peakMultiplier: number;
  occurredAt: Date;
}

async function getFirstCallPerformanceForMintInGuild(
  scan: LiveTokenAnalytics,
  guildId: string,
  ctx: BotCommandContext,
): Promise<CallPerformanceLine | null> {
  const [call] = await db
    .select()
    .from(callsTable)
    .where(
      and(
        eq(callsTable.mint, scan.mint),
        eq(callsTable.guildId, guildId),
      ),
    )
    .orderBy(asc(callsTable.calledAt), asc(callsTable.id))
    .limit(1);
  if (!call) return null;

  const [peakScan] = await db
    .select({
      marketCapUsd: tokenScansTable.marketCapUsd,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
        gte(tokenScansTable.scannedAt, call.calledAt),
      ),
    )
    .orderBy(desc(tokenScansTable.marketCapUsd))
    .limit(1);
  const [caller] = await db
    .select({
      id: callersTable.id,
      username: callersTable.username,
      discordUserId: callersTable.discordUserId,
    })
    .from(callersTable)
    .where(eq(callersTable.id, call.callerId));
  if (!caller || call.entryMarketCapUsd <= 0) return null;

  const [callerScan] = await db
    .select({ rawSnapshot: tokenScansTable.rawSnapshot })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        eq(tokenScansTable.scannedByDiscordId, caller.discordUserId),
        lte(tokenScansTable.scannedAt, call.calledAt),
        sql`${tokenScansTable.rawSnapshot}->'_botContext'->>'guildId' = ${guildId}`,
      ),
    )
    .orderBy(desc(tokenScansTable.scannedAt))
    .limit(1);
  const botContext = callerScan?.rawSnapshot?._botContext;
  const savedAvatarUrl =
    botContext && typeof botContext === "object" && "avatarUrl" in botContext
      ? botContext.avatarUrl
      : null;
  const avatarUrl =
    typeof savedAvatarUrl === "string"
      ? savedAvatarUrl
      : caller.discordUserId === ctx.discordUserId
        ? ctx.avatarUrl ?? (await fetchDiscordAvatarUrl(caller.discordUserId))
        : await fetchDiscordAvatarUrl(caller.discordUserId);
  const observedPeakMultiplier =
    peakScan
      ? peakScan.marketCapUsd / call.entryMarketCapUsd
      : 1;
  const currentMultiplier = scan.marketCapUsd / call.entryMarketCapUsd;
  const storedPeakMultiplier =
    call.athMarketCapUsd / call.entryMarketCapUsd;
  return {
    username: caller.username,
    avatarUrl,
    entryMarketCapUsd: call.entryMarketCapUsd,
    callAge: formatCallAge(Date.now() - call.calledAt.getTime()),
    currentMultiplier,
    peakMultiplier: Math.max(
      1,
      currentMultiplier,
      observedPeakMultiplier,
      storedPeakMultiplier,
    ),
    occurredAt: call.calledAt,
  };
}

async function getFirstChatCaPerformanceForMintInGuild(
  scan: LiveTokenAnalytics,
  guildId: string,
  ctx: BotCommandContext,
): Promise<CallPerformanceLine | null> {
  const [firstChatCa] = await db
    .select({
      marketCapUsd: tokenScansTable.marketCapUsd,
      scannedAt: tokenScansTable.scannedAt,
      scannedByDiscordId: tokenScansTable.scannedByDiscordId,
      username: sql<string | null>`${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username'`,
      avatarUrl: sql<string | null>`${tokenScansTable.rawSnapshot}->'_botAttribution'->>'avatarUrl'`,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        sql`${tokenScansTable.rawSnapshot}->'_botAttribution'->>'kind' = 'chat-ca'`,
        sql`${scanGuildIdExpr} = ${guildId}`,
      ),
    )
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  if (!firstChatCa?.username || firstChatCa.marketCapUsd <= 0) return null;

  const [peakScan] = await db
    .select({ marketCapUsd: tokenScansTable.marketCapUsd })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
        gte(tokenScansTable.scannedAt, firstChatCa.scannedAt),
      ),
    )
    .orderBy(desc(tokenScansTable.marketCapUsd))
    .limit(1);
  const currentMultiplier =
    scan.marketCapUsd / firstChatCa.marketCapUsd;
  const observedPeakMultiplier = peakScan
    ? peakScan.marketCapUsd / firstChatCa.marketCapUsd
    : currentMultiplier;
  const avatarUrl =
    firstChatCa.avatarUrl ??
    (firstChatCa.scannedByDiscordId === ctx.discordUserId
      ? ctx.avatarUrl
      : undefined) ??
    (firstChatCa.scannedByDiscordId
      ? await fetchDiscordAvatarUrl(firstChatCa.scannedByDiscordId)
      : undefined);
  return {
    username: firstChatCa.username,
    avatarUrl,
    entryMarketCapUsd: firstChatCa.marketCapUsd,
    callAge: formatCallAge(Date.now() - firstChatCa.scannedAt.getTime()),
    currentMultiplier,
    peakMultiplier: Math.max(currentMultiplier, observedPeakMultiplier),
    occurredAt: firstChatCa.scannedAt,
  };
}

async function getFirstCallerPerformanceForMintInGuild(
  scan: LiveTokenAnalytics,
  guildId: string,
  ctx: BotCommandContext,
): Promise<CallPerformanceLine | null> {
  const [firstCall, firstChatCa] = await Promise.all([
    getFirstCallPerformanceForMintInGuild(scan, guildId, ctx),
    getFirstChatCaPerformanceForMintInGuild(scan, guildId, ctx),
  ]);
  if (!firstCall) return firstChatCa;
  if (!firstChatCa) return firstCall;
  return firstCall.occurredAt <= firstChatCa.occurredAt
    ? firstCall
    : firstChatCa;
}

export async function recordLiveScanAndCall(params: {
  mint: string;
  ctx: BotCommandContext;
  chatCaAttribution?: boolean;
}) {
  const guildId = resolveGroupId(params.ctx);
  const scan = await scanSolanaTokenLive(params.mint);
  const [initialScan] = await db
    .select({
      fdvUsd: tokenScansTable.fdvUsd,
      scannedAt: tokenScansTable.scannedAt,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
      ),
    )
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);

  const scanHistoryId = await saveTokenScanSnapshot(scan, params.ctx, {
    chatCaAttribution: params.chatCaAttribution,
  });

  const caller = await getOrCreateCaller(params.ctx);
  const existingForMint = await db
    .select()
    .from(callsTable)
    .where(
      and(
        eq(callsTable.mint, scan.mint),
        eq(callsTable.guildId, guildId),
      ),
    )
    .limit(1);

  const [call] = await db
    .insert(callsTable)
    .values({
      callerId: caller.callerId,
      mint: scan.mint,
      symbol: scan.symbol,
      name: scan.name,
      guildId,
      channelId: params.ctx.channelId ?? "#alpha-calls",
      entryPriceUsd: scan.priceUsd,
      entryMarketCapUsd: scan.marketCapUsd,
      currentPriceUsd: scan.priceUsd,
      currentMarketCapUsd: scan.marketCapUsd,
      athPriceUsd: scan.priceUsd,
      athMarketCapUsd: scan.marketCapUsd,
      currentMultiplier: 1,
      athMultiplier: 1,
      netReturnPct: 0,
      isFirstCall: existingForMint.length === 0,
    })
    .returning();

  await syncCallerEligibility(caller.id);
  const firstCallPerformance = await getFirstCallerPerformanceForMintInGuild(
    scan,
    guildId,
    params.ctx,
  );

  const embed = buildScannerEmbed(
    scan,
    {
      firstCallPerformance: firstCallPerformance ?? undefined,
    },
    initialScan,
  );

  return { scan, embed, call: call!, scanHistoryId };
}

export async function executeDiscordCommand(
  rawInput: string,
  ctx: BotCommandContext,
): Promise<BotCommandResult> {
  const trimmed = rawInput.trim();
  const parts = trimmed.split(/\s+/);
  const rawCmd = (parts[0] ?? "").toLowerCase();
  const arg1 = parts[1];

  // Auto-scan pasted Solana addresses in server channels.
  if (!rawCmd.startsWith("/") && !rawCmd.startsWith("!")) {
    const addresses = extractSolanaAddresses(trimmed);
    if (addresses.length > 0) {
      const result = await recordLiveScanAndCall({
        mint: addresses[0]!,
        ctx,
        chatCaAttribution: true,
      });
      return {
        command: "auto_scan",
        content: buildDiscordScanHeading(result.scan),
        scan: result.scan,
        embed: result.embed,
        data: { callId: result.call.id, scanId: result.scanHistoryId },
      };
    }
  }

  const cmd = rawCmd.replace(/^[/!]/, "");

  if (cmd === "scan" || cmd === "dp" || cmd === "call") {
    if (!arg1 || !isValidSolanaAddress(arg1)) {
      return {
        command: cmd,
        content: `Usage: \`/${cmd} <solana_mint_address>\` (e.g. \`/${cmd} DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263\`)`,
      };
    }
    const result = await recordLiveScanAndCall({
      mint: arg1,
      ctx,
    });
    return {
      command: cmd === "dp" ? "scan" : cmd,
      content: buildDiscordScanHeading(result.scan),
      scan: result.scan,
      embed: result.embed,
      data: { callId: result.call.id, scanId: result.scanHistoryId },
    };
  }

  if (cmd === "pnl") {
    const guildId = resolveGroupId(ctx);
    if (arg1 && !isValidSolanaAddress(arg1)) {
      return {
        command: "pnl",
        content: "Usage: `/pnl [solana_mint_address]` — leave the mint blank to check your latest tracked coin.",
      };
    }

    let selectedMint = arg1;
    if (!selectedMint) {
      const caller = await getOrCreateCaller(ctx);
      const [[latestCall], [latestScan]] = await Promise.all([
        db
          .select({ mint: callsTable.mint, calledAt: callsTable.calledAt })
          .from(callsTable)
          .where(
            and(
              eq(callsTable.callerId, caller.callerId),
              eq(callsTable.guildId, guildId),
            ),
          )
          .orderBy(desc(callsTable.calledAt))
          .limit(1),
        db
          .select({ mint: tokenScansTable.mint, scannedAt: tokenScansTable.scannedAt })
          .from(tokenScansTable)
          .where(
            and(
              eq(tokenScansTable.scannedByDiscordId, ctx.discordUserId),
              sql`${scanGuildIdExpr} = ${guildId}`,
            ),
          )
          .orderBy(desc(tokenScansTable.scannedAt))
          .limit(1),
      ]);

      if (!latestCall && !latestScan) {
        return {
          command: "pnl",
          content: "You have no scanned coins or calls in this group yet. Use `/scan <mint>` or `/call <mint>` to start tracking one.",
        };
      }
      selectedMint =
        latestScan &&
        (!latestCall || latestScan.scannedAt > latestCall.calledAt)
          ? latestScan.mint
          : latestCall!.mint;
    }

    const [firstCall, firstChatCa, firstScan] = await Promise.all([
      getFirstPnlCallForMint(selectedMint, guildId),
      getFirstPnlChatCaForMint(selectedMint, guildId),
      getFirstPnlScanForMint(selectedMint, guildId),
    ]);
    const chatCaWasFirst =
      firstChatCa !== null &&
      (!firstCall || firstChatCa.occurredAt < firstCall.calledAt);
    const call = chatCaWasFirst ? null : firstCall;
    const firstCaller = chatCaWasFirst
      ? firstChatCa?.caller ?? firstScan?.caller ?? null
      : firstCall ?? firstScan?.caller ?? null;
    const scanTracking = call
      ? null
      : firstChatCa?.tracking ??
        firstScan?.tracking ??
        (await getPersonalScanTracking(ctx.discordUserId, selectedMint, guildId));
    if (!call && !scanTracking) {
      return {
        command: "pnl",
        content: `No scan or call is saved for that mint in this group. Use \`/scan ${selectedMint}\` or \`/call ${selectedMint}\` first.`,
      };
    }

    let scan: LiveTokenAnalytics;
    try {
      scan = await scanSolanaTokenLive(selectedMint);
    } catch {
      return {
        command: "pnl",
        content: "I couldn't refresh the live price, so I didn't show a PnL estimate. Try again shortly.",
        data: { mint: selectedMint, refreshed: false },
      };
    }

    const entryPriceUsd = call?.entryPriceUsd ?? scanTracking!.entryScan.priceUsd;
    const entryMarketCapUsd =
      call?.entryMarketCapUsd ?? scanTracking!.entryScan.marketCapUsd;
    const trackedAt = call?.calledAt ?? scanTracking!.entryScan.scannedAt;
    const previousBestMultiplier =
      call?.athMultiplier ?? scanTracking!.bestMultiplier;
    const previousPeakMarketCapUsd =
      call?.athMarketCapUsd ?? scanTracking!.peakMarketCapScan.marketCapUsd;
    const pnl = calculateCallPnl(
      entryPriceUsd,
      scan.priceUsd,
      previousBestMultiplier,
    );
    if (!pnl) {
      return {
        command: "pnl",
        content: "A valid entry and current price are required to calculate this coin's PnL.",
        data: { mint: selectedMint, refreshed: false },
      };
    }

    const [marketCapHistory, observedPeakMarketCapRows] = await Promise.all([
      getPnlMarketCapCandles(
        selectedMint,
        trackedAt.toISOString(),
        scan.bondingCurvePool,
      ),
      call
        ? db
            .select({ marketCapUsd: tokenScansTable.marketCapUsd })
            .from(tokenScansTable)
            .where(
              and(
                eq(tokenScansTable.mint, selectedMint),
                sql`${scanGuildIdExpr} = ${guildId}`,
                gte(tokenScansTable.scannedAt, trackedAt),
              ),
            )
            .orderBy(desc(tokenScansTable.marketCapUsd))
            .limit(1)
        : Promise.resolve([]),
    ]);
    const historicalPeakMarketCapUsd = marketCapHistory
      ? getPeakMarketCapWithinInterval(
          marketCapHistory.candles,
          Math.floor(trackedAt.getTime() / 1000),
          marketCapHistory.endTimeSec,
        )
      : null;
    const peakLabel =
      historicalPeakMarketCapUsd === null ? "Tracked peak" : "Peak";

    const reachedNewPeak = pnl.currentMultiplier > previousBestMultiplier;
    const observedPeakMarketCapUsd =
      observedPeakMarketCapRows[0]?.marketCapUsd ?? 0;
    const peakMarketCapUsd = Math.max(
      previousPeakMarketCapUsd,
      observedPeakMarketCapUsd,
      historicalPeakMarketCapUsd ?? 0,
      scan.marketCapUsd,
    );
    const currentMarketCapMultiplier =
      entryMarketCapUsd > 0
        ? scan.marketCapUsd / entryMarketCapUsd
        : pnl.currentMultiplier;
    const peakMarketCapMultiplier =
      entryMarketCapUsd > 0
        ? Math.max(currentMarketCapMultiplier, peakMarketCapUsd / entryMarketCapUsd)
        : pnl.athMultiplier;
    const marketCapReturnPct = (currentMarketCapMultiplier - 1) * 100;
    if (call) {
      await db
        .update(callsTable)
        .set({
          currentPriceUsd: scan.priceUsd,
          currentMarketCapUsd: scan.marketCapUsd,
          currentMultiplier: pnl.currentMultiplier,
          athMultiplier: pnl.athMultiplier,
          athPriceUsd: reachedNewPeak ? scan.priceUsd : call.athPriceUsd,
          athMarketCapUsd: Math.max(
            call.athMarketCapUsd,
            observedPeakMarketCapUsd,
            historicalPeakMarketCapUsd ?? 0,
            scan.marketCapUsd,
          ),
          netReturnPct: pnl.netReturnPct,
          lastUpdatedAt: new Date(),
        })
        .where(eq(callsTable.id, call.id));
      const [callIdentity] = await db
        .select()
        .from(callersTable)
        .where(eq(callersTable.id, call.callerId))
        .limit(1);
      if (callIdentity) {
        const callGroupCaller = await getOrCreateCallerGroupProfile(
          callIdentity,
          call.guildId,
        );
        await syncCallerEligibility(callGroupCaller.id);
      }
    }
    await saveTokenScanSnapshot(scan, ctx);

    const trackedAge = formatCallAge(Date.now() - trackedAt.getTime());
    const trackingLabel = call ? "Called" : "First scanned";
    const returnColor =
      currentMarketCapMultiplier >= 1 ? 0x22c55e : 0xef4444;
    const callerAvatarUrl =
      firstCaller?.avatarUrl ??
      (firstCaller?.discordUserId === ctx.discordUserId
        ? ctx.avatarUrl
        : undefined);
    const callerAvatarDataUri =
      firstCaller?.discordUserId === ctx.discordUserId
        ? ctx.callerAvatarDataUri
        : undefined;
    const attributedTelegramAvatar =
      await getAttributedTelegramAvatarDataUri(
        firstCaller?.discordUserId,
      );
    const cardCaller = firstCaller
      ? `${firstCaller.displayName || firstCaller.username} (@${firstCaller.username})`
      : "Unknown caller";
    let imageAttachment: BotCommandResult["imageAttachment"];
    try {
      imageAttachment = {
        fileName: "pnl-card.png",
        data: await generatePnlCardImage({
          tokenName: scan.name,
          tokenSymbol: scan.symbol,
          tokenMint: scan.mint,
          tokenImageUrl: scan.imageUrl,
          tokenFallbackImageUrl: scan.fallbackImageUrl,
          peakMultiplier: peakMarketCapMultiplier.toFixed(2),
          entryMarketCap: formatCompactUsd(entryMarketCapUsd),
          currentMarketCap: formatCompactUsd(scan.marketCapUsd),
          peakMarketCap: formatCompactUsd(peakMarketCapUsd),
          peakLabel,
          trackingLabel,
          callAge: trackedAge,
          caller: cardCaller,
          referralCode: firstCaller?.username ?? "scanny",
          callerAvatarUrl,
          callerAvatarDataUri: attributedTelegramAvatar ?? callerAvatarDataUri,
        }),
      };
    } catch (err) {
      logger.warn({ err, mint: selectedMint }, "PnL card image generation failed");
    }
    return {
      command: "pnl",
      content: imageAttachment
        ? historicalPeakMarketCapUsd === null
          ? "Historical market-cap data was unavailable; this card shows the bot-tracked peak."
          : undefined
        : `📈 **${scan.symbol} PnL** — ${peakMarketCapMultiplier.toFixed(2)}x ${peakLabel.toLowerCase()}`,
      scan,
      ...(imageAttachment ? { imageAttachment } : {}),
      embed: {
        title: `${scan.symbol} — ${peakMarketCapMultiplier.toFixed(2)}x ${peakLabel.toLowerCase()}`,
        url: scan.links.dexscreener,
        description: `${trackingLabel} at **${formatCompactUsd(entryMarketCapUsd)} MC** · **${trackedAge} ago** ${firstCaller ? `by @${firstCaller.username}` : "caller details unavailable"}`,
        color: returnColor,
        thumbnailUrl: scan.imageUrl ?? undefined,
        fields: [
          {
            name: "Current return",
            value: `**${currentMarketCapMultiplier.toFixed(2)}x** · **${formatPct(marketCapReturnPct)}**`,
            inline: true,
          },
          {
            name: "Market cap",
            value: `${formatCompactUsd(entryMarketCapUsd)} → **${formatCompactUsd(scan.marketCapUsd)}**`,
            inline: true,
          },
          {
            name: `${peakLabel} multiple`,
            value: `**${peakMarketCapMultiplier.toFixed(2)}x**`,
            inline: true,
          },
          {
            name: `${peakLabel} market cap`,
            value: formatCompactUsd(peakMarketCapUsd),
            inline: true,
          },
          {
            name: "Mint",
            value: `\`${selectedMint}\``,
            inline: false,
          },
        ],
        footerText: `Live market cap refreshed ${new Date(scan.fetchedAt).toLocaleString()} · Market-cap change only; not realized profit`,
        timestamp: scan.fetchedAt,
      },
      data: {
        ...(call ? { callId: call.id } : {}),
        source: call ? "call" : "scan",
        firstCallerUsername: firstCaller?.username ?? null,
        mint: selectedMint,
        currentMultiplier: currentMarketCapMultiplier,
        athMultiplier: peakMarketCapMultiplier,
        entryMarketCapUsd,
        currentMarketCapUsd: scan.marketCapUsd,
        peakMarketCapUsd,
        peakSource:
          historicalPeakMarketCapUsd === null
            ? "bot-tracked"
            : "historical-market-cap-chart",
        netReturnPct: marketCapReturnPct,
        priceCurrentMultiplier: pnl.currentMultiplier,
        priceReturnPct: pnl.netReturnPct,
        refreshed: true,
      },
    };
  }

  if (cmd === "wallet") {
    const guildId = resolveGroupId(ctx);
    if (arg1 && !isValidSolanaAddress(arg1)) {
      return {
        command: "wallet",
        ephemeral: true,
        content: "That is not a valid Solana address. The wallet was not changed.",
        data: { updated: false },
      };
    }

    const caller = await getOrCreateCaller(ctx);
    if (arg1) {
      const now = new Date();
      if (isPrivateGroupId(guildId)) {
        await Promise.all([
          db
            .update(callersTable)
            .set({ payoutWallet: arg1, updatedAt: now })
            .where(eq(callersTable.id, caller.callerId)),
          db
            .update(callerGroupProfilesTable)
            .set({ payoutWallet: arg1, updatedAt: now })
            .where(eq(callerGroupProfilesTable.callerId, caller.callerId)),
        ]);
      } else {
        await db
          .update(callerGroupProfilesTable)
          .set({ payoutWallet: arg1, updatedAt: now })
          .where(eq(callerGroupProfilesTable.id, caller.id));
      }
      const maskedWallet = maskPayoutWalletAddress(arg1);
      return {
        command: "wallet",
        ephemeral: true,
        content: `Payout wallet saved as \`${maskedWallet}\`. Future payouts will be recorded to this address; no on-chain transfer is sent.`,
        data: { updated: true, maskedWallet },
      };
    }

    const maskedWallet = caller.payoutWallet
      ? maskPayoutWalletAddress(caller.payoutWallet)
      : null;
    return {
      command: "wallet",
      ephemeral: true,
      content: maskedWallet
        ? `Your payout wallet is \`${maskedWallet}\`. Use \`/wallet address:<Solana address>\` to change it.`
        : "No payout wallet is set. Use `/wallet address:<Solana address>` to add one.",
      data: { configured: Boolean(maskedWallet), maskedWallet },
    };
  }

  if (cmd === "lb" || cmd === "top") {
    const guildId = resolveGroupId(ctx);
    const tf =
      arg1 === "7d" || arg1 === "30d" || arg1 === "all" ? arg1 : "all";
    const entries = await getFullLeaderboard({ timeframe: tf, guildId });
    const lines = entries.slice(0, 10).map((e) => {
      const badge =
        e.caller.certificationStatus === "certified"
          ? "[CERTIFIED]"
          : e.caller.certificationStatus === "eligible"
            ? "[ELIGIBLE]"
            : "";
      return `**#${e.rank}** @${e.caller.username} ${badge} — Hit Rate: **${e.hitRatePct}%** | Ret: **${formatPct(e.aggregateReturnPct)}** | Calls: **${e.totalCalls}** | Best ATH: **${e.bestAthMultiplier}x**`;
    });

    return {
      command: "lb",
      embed: {
        title: `Caller Leaderboard (${tf.toUpperCase()})`,
        url: "https://dexscreener.com/solana",
        description:
          lines.length > 0 ? lines.join("\n") : "No calls recorded in this group yet.",
        color: 0x3b82f6,
        fields: [
          {
            name: "Certification Gate",
            value:
              "≥10 all-time calls • ≥60% net-positive hit rate • Manual admin review",
            inline: false,
          },
        ],
        footerText: "",
        timestamp: new Date().toISOString(),
      },
      data: { timeframe: tf, guildId, count: entries.length },
    };
  }

  if (cmd === "profile" || cmd === "calls" || cmd === "status") {
    const guildId = resolveGroupId(ctx);
    const targetUsername =
      cmd === "status" ? undefined : arg1?.replace(/^@/, "");
    let caller: GroupCaller | undefined;
    if (targetUsername) {
      const [identity] = await db
        .select()
        .from(callersTable)
        .where(eq(callersTable.username, targetUsername))
        .limit(1);
      if (identity) {
        const [existingProfile] = await db
          .select({ id: callerGroupProfilesTable.id })
          .from(callerGroupProfilesTable)
          .where(
            and(
              eq(callerGroupProfilesTable.callerId, identity.id),
              eq(callerGroupProfilesTable.guildId, guildId),
            ),
          )
          .limit(1);
        const [existingCall] = existingProfile
          ? [existingProfile]
          : await db
              .select({ id: callsTable.id })
              .from(callsTable)
              .where(
                and(
                  eq(callsTable.callerId, identity.id),
                  eq(callsTable.guildId, guildId),
                ),
              )
              .limit(1);
        if (existingCall) {
          caller = await getOrCreateCallerGroupProfile(identity, guildId);
        }
      }
    } else {
      caller = await getOrCreateCaller(ctx);
    }

    if (!caller) {
      return {
        command: cmd === "status" ? "status" : "profile",
        content: `Caller @${targetUsername} not found in this group.`,
      };
    }

    const { caller: refreshedCaller, evaluation: evalRes } =
      await syncCallerEligibility(caller.id);
    caller = refreshedCaller;

    return {
      command: cmd === "status" ? "status" : "profile",
      embed: {
        title:
          cmd === "status"
            ? `Caller Status — ${caller.displayName} (@${caller.username})`
            : `Caller Profile — ${caller.displayName} (@${caller.username})`,
        url: "https://solscan.io",
        description: `Status: **${caller.certificationStatus.toUpperCase()}**`,
        color:
          caller.certificationStatus === "certified"
            ? 0x10b981
            : caller.certificationStatus === "eligible"
              ? 0xf59e0b
              : 0x64748b,
        fields: [
          {
            name: "All-Time Calls",
            value: `**${evalRes.totalCallsCount} / 10** (${evalRes.meetsCallCount ? "PASS" : "NEED MORE"})`,
            inline: true,
          },
          {
            name: "Hit Rate",
            value: `**${evalRes.hitRatePct}%** (≥60% ${evalRes.meetsHitRate ? "PASS" : "FAIL"})`,
            inline: true,
          },
          {
            name: "Net-Positive Calls",
            value: `**${evalRes.positiveCallsCount} / ${evalRes.totalCallsCount}**`,
            inline: true,
          },
        ],
        footerText: `Best ATH: ${evalRes.bestAthMultiplier}x • Avg ATH: ${evalRes.avgAthMultiplier}x`,
        timestamp: new Date().toISOString(),
      },
      data: { caller, evaluation: evalRes },
    };
  }

  if (cmd === "treasury") {
    return {
      command: "treasury",
      embed: {
        title: "Fee Collection on Solscan",
        url: FEE_COLLECTION_SOLSCAN_URL,
        description: `[Open the fee-collection account on Solscan](${FEE_COLLECTION_SOLSCAN_URL})`,
        color: 0x8b5cf6,
        fields: [],
        footerText: "",
        timestamp: new Date().toISOString(),
      },
    };
  }

  return {
    command: cmd === "commands" ? "commands" : "help",
    embed: {
      title: "Scanny Solana Scanner — Commands",
      url: "https://dexscreener.com/solana",
      description:
        "Live Solana scanning and caller analytics.",
      color: 0x06b6d4,
      fields: [
        {
          name: "Scanning (Live Solana Data)",
          value:
            "`/scan <mint>` — Full token scan; counts as caller activity unless removed within 15 seconds\n*Or paste any Solana CA directly in chat*",
          inline: false,
        },
        {
          name: "Caller Analytics, PnL & Certification",
          value:
            "`/call <mint>` — Same scan and caller tracking as `/scan`\n📝 Add thesis on a call — Submit or update your coin thesis\n`/pnl [mint]` — Live coin PnL; mint lookups use the first caller's entry and attribution\n`/status` — Check your caller status, hit rate, and certification progress\n`/lb [7d|30d|all]` — Top callers by hit rate and return\n`/profile [user]` — Check a caller's certification gate progress\n`/wallet [address]` — Privately set or check your payout wallet",
          inline: false,
        },
        {
          name: "Fee Collection",
          value:
            "`/treasury` — Open the fee-collection account on Solscan",
          inline: false,
        },
        {
          name: "Help",
          value: "`/help` or `/commands` — Show this complete command list",
          inline: false,
        },
      ],
      footerText: "",
      timestamp: new Date().toISOString(),
    },
  };
}

function toDiscordJsEmbed(
  payload: ScannerEmbedPayload,
  imageAttachment?: BotCommandResult["imageAttachment"],
): EmbedBuilder {
  const builder = new EmbedBuilder()
    .setDescription(payload.description)
    .setColor(payload.color);

  if (payload.title) {
    builder.setTitle(payload.title);
    if (payload.url) builder.setURL(payload.url);
  }
  if (payload.thumbnailUrl) {
    builder.setThumbnail(payload.thumbnailUrl);
  }
  if (imageAttachment) {
    builder.setImage(`attachment://${imageAttachment.fileName}`);
  }
  if (payload.footerText) {
    builder.setFooter({
      text: payload.footerText,
      ...(payload.footerIconUrl ? { iconURL: payload.footerIconUrl } : {}),
    });
  }
  if (payload.timestamp) {
    builder.setTimestamp(new Date(payload.timestamp));
  }
  for (const field of payload.fields) {
    builder.addFields({
      name: field.name,
      value: field.value,
      inline: field.inline ?? false,
    });
  }
  return builder;
}

function toDiscordActionRow(
  scan: LiveTokenAnalytics,
  callId?: number,
  scanHistoryId?: number,
): ActionRowBuilder<ButtonBuilder> {
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (scanHistoryId !== undefined) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(
          `scan:dismiss:${scan.mint}:${scanHistoryId}:${callId ?? ""}`,
        )
        .setEmoji("❌")
        .setStyle(ButtonStyle.Danger),
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`scan:copy:${scan.mint}`)
      .setLabel("Copy CA")
      .setEmoji("📋")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`scan:refresh:${scan.mint}`)
      .setLabel("Refresh")
      .setEmoji("♻️")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setEmoji("🔭")
      .setStyle(ButtonStyle.Link)
      .setURL(scan.links.dexscreener),
  );
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(
        callId === undefined
          ? `scan:thesis:${scan.mint}`
          : `call:thesis:${callId}`,
      )
      .setLabel("Add thesis")
      .setEmoji("📝")
      .setStyle(ButtonStyle.Primary),
  );
  return row;
}

export const SLASH_COMMANDS = [
  new SlashCommandBuilder()
    .setName("scan")
    .setDescription("Scan a token; counts as caller activity unless dismissed")
    .addStringOption((opt) =>
      opt.setName("mint").setDescription("Solana token mint address").setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("call")
    .setDescription("Scan a token and record it as caller activity")
    .addStringOption((opt) =>
      opt.setName("mint").setDescription("Solana token mint address").setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("pnl")
    .setDescription("Show live coin PnL attributed to the first caller")
    .addStringOption((opt) =>
      opt
        .setName("mint")
        .setDescription("Solana mint address (optional)")
        .setRequired(false),
    ),
  new SlashCommandBuilder()
    .setName("lb")
    .setDescription("Caller hit-rate and return leaderboard")
    .addStringOption((opt) =>
      opt
        .setName("timeframe")
        .setDescription("Timeframe")
        .addChoices(
          { name: "7 Days", value: "7d" },
          { name: "30 Days", value: "30d" },
          { name: "All Time", value: "all" },
        ),
    ),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Check your caller status, hit rate, and certification progress"),
  new SlashCommandBuilder()
    .setName("profile")
    .setDescription("Check caller stats and certification gate progress")
    .addStringOption((opt) =>
      opt.setName("username").setDescription("Caller username"),
    ),
  new SlashCommandBuilder()
    .setName("wallet")
    .setDescription("Privately set or check your payout wallet")
    .addStringOption((opt) =>
      opt.setName("address").setDescription("Solana wallet address"),
    ),
  new SlashCommandBuilder()
    .setName("treasury")
    .setDescription("Open the fee-collection account on Solscan"),
  new SlashCommandBuilder()
    .setName("help")
    .setDescription("Show all available bot commands"),
  new SlashCommandBuilder()
    .setName("commands")
    .setDescription("List all available bot commands"),
];

let botStatus: {
  connected: boolean;
  mode: "live_discord" | "offline";
  botTag: string | null;
  guildCount: number;
  lastError: string | null;
} = {
  connected: false,
  mode: "offline",
  botTag: null,
  guildCount: 0,
  lastError: null,
};

export function getDiscordBotStatus() {
  return botStatus;
}

export async function sendDiscordMonetizationWelcome(
  discordUserId: string,
  image: Buffer,
): Promise<{ messageSent: boolean; cardSent: boolean }> {
  if (!activeDiscordClient?.isReady()) {
    throw new Error("Discord bot is not connected.");
  }
  const user = await activeDiscordClient.users.fetch(discordUserId);
  await user.send({
    content:
      `🎉 Congratulations <@${discordUserId}>, you've been monetized!\n\nTo link your payout wallet, reply in this private chat with just the Solana address you want future earnings sent to. The bot will confirm with a masked address. Never share your seed phrase or private key. Payouts are sent manually after admin confirmation.`,
    allowedMentions: { users: [discordUserId], parse: [] },
  });
  try {
    await user.send({
      files: [new AttachmentBuilder(image, { name: "scanny-monetized.png" })],
    });
    return { messageSent: true, cardSent: true };
  } catch {
    return { messageSent: true, cardSent: false };
  }
}

export async function sendDiscordMonetizationAnnouncement(
  guildId: string,
  channelId: string,
  discordUserId: string,
  image: Buffer,
): Promise<{ messageSent: boolean; cardSent: boolean }> {
  if (!activeDiscordClient?.isReady()) {
    throw new Error("Discord bot is not connected.");
  }
  const guild = await activeDiscordClient.guilds.fetch(guildId);
  const channel = await guild.channels.fetch(channelId);
  if (!channel?.isTextBased() || !("send" in channel)) {
    throw new Error("The caller's original call channel cannot receive messages.");
  }
  await channel.send({
    content: `🎉 Congratulations <@${discordUserId}>, you've been monetized!`,
    allowedMentions: { users: [discordUserId], parse: [] },
  });
  try {
    await channel.send({
      files: [new AttachmentBuilder(image, { name: "scanny-monetized.png" })],
    });
    return { messageSent: true, cardSent: true };
  } catch {
    return { messageSent: true, cardSent: false };
  }
}

export async function sendDiscordManualPayoutCard(
  discordUserId: string,
  image: Buffer,
  message: string,
  isPublic: boolean,
  guildId?: string,
  channelId?: string,
): Promise<void> {
  if (!activeDiscordClient?.isReady()) {
    throw new Error("Discord bot is not connected.");
  }
  const attachment = new AttachmentBuilder(image, {
    name: "scanny-payment-card.png",
  });

  if (!isPublic) {
    const user = await activeDiscordClient.users.fetch(discordUserId);
    await user.send({
      content: message,
      allowedMentions: { users: [discordUserId], parse: [] },
      files: [attachment],
    });
    return;
  }

  if (!guildId || !channelId) {
    throw new Error("The caller's original call channel is unavailable.");
  }
  const guild = await activeDiscordClient.guilds.fetch(guildId);
  const channel = await guild.channels.fetch(channelId);
  if (!channel?.isTextBased() || !("send" in channel)) {
    throw new Error("The caller's original call channel cannot receive messages.");
  }
  await channel.send({
    content: message,
    files: [attachment],
    allowedMentions: { users: [discordUserId], parse: [] },
  });
}

export async function startDiscordBotIfConfigured(): Promise<void> {
  const token = process.env["DISCORD_BOT_TOKEN"];
  if (!token) {
    activeDiscordClient = null;
    botStatus = {
      connected: false,
      mode: "offline",
      botTag: null,
      guildCount: 0,
      lastError: null,
    };
    logger.info("DISCORD_BOT_TOKEN not set; Discord bot is offline.");
    return;
  }

  try {
    const client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
      partials: [Partials.Channel],
    });
    activeDiscordClient = client;

    client.once("ready", async (readyClient) => {
      botStatus = {
        connected: true,
        mode: "live_discord",
        botTag: readyClient.user.tag,
        guildCount: readyClient.guilds.cache.size,
        lastError: null,
      };
      recordOperationSignal("discord", true);
      logger.info(
        { botTag: readyClient.user.tag, guilds: readyClient.guilds.cache.size },
        "Discord bot connected",
      );
      await validateConfiguredPhanesDiscordChannel(readyClient);

      try {
        const rest = new REST({ version: "10" }).setToken(token);
        await rest.put(Routes.applicationCommands(readyClient.user.id), {
          body: SLASH_COMMANDS.map((c) => c.toJSON()),
        });
        logger.info("Registered Discord slash commands");
      } catch (err) {
        logger.error({ err }, "Failed to register Discord slash commands");
      }
    });
    client.on("shardDisconnect", () => {
      botStatus = {
        ...botStatus,
        connected: false,
        mode: "offline",
        lastError: "Discord connection was interrupted.",
      };
      recordOperationSignal("discord", false, "Discord connection was interrupted.");
    });
    client.on("shardResume", () => {
      botStatus = {
        ...botStatus,
        connected: true,
        mode: "live_discord",
        lastError: null,
      };
      recordOperationSignal("discord", true);
    });

    client.on("interactionCreate", async (interaction) => {
      if (interaction.isChatInputCommand()) {
        await handleSlashInteraction(interaction);
      } else if (interaction.isButton()) {
        await handleScanButton(interaction);
      } else if (interaction.isModalSubmit()) {
        await handleThesisModalSubmit(interaction);
      }
    });

    client.on("messageCreate", async (message) => {
      if (message.author.bot) {
        await handlePhanesDiscordRelayReply(message);
        return;
      }
      if (message.channel.isDMBased()) {
        const input = message.content.trim();
        const requestsWallet = /^\/wallet(?:\s|$)/i.test(input);
        const walletAddress = parsePrivateWalletReply(input);
        if (!walletAddress) {
          if (requestsWallet) {
            await message.reply(
              "Reply with just a valid Solana payout wallet address. Never send a seed phrase or private key.",
            );
          }
          return;
        }

        try {
          const result = await executeDiscordCommand(`/wallet ${walletAddress}`, {
            discordUserId: message.author.id,
            username: message.author.username,
            displayName: message.author.displayName,
            avatarUrl: message.author.displayAvatarURL({ size: 64 }),
            channelId: message.channelId,
            guildId: `discord-dm:${message.author.id}`,
          });
          await message.reply({
            content: result.content ?? "Payout wallet updated.",
            allowedMentions: { parse: [] },
          });
        } catch {
          await message.reply(
            "I couldn't save that payout wallet. Check the address and try again.",
          );
        }
        return;
      }
      const addresses = extractSolanaAddresses(message.content);
      if (addresses.length === 0) return;

      try {
        const res = await executeDiscordCommand(addresses[0]!, {
          discordUserId: message.author.id,
          username: message.author.username,
          displayName: message.author.displayName,
          avatarUrl: message.author.displayAvatarURL({ size: 64 }),
          channelId: message.channelId,
          guildId: message.guildId ?? `discord-dm:${message.author.id}`,
        });
        if (res.embed) {
          const embed = toDiscordJsEmbed(res.embed, res.imageAttachment);
          if (res.scan && message.guildId) {
            await addThesesToEmbed(embed, message.guildId, res.scan.mint);
          }
          const scanHistoryId =
            typeof res.data?.scanId === "number" ? res.data.scanId : undefined;
          const callId =
            typeof res.data?.callId === "number" ? res.data.callId : undefined;
          const replyMessage = await message.reply({
            content: res.content,
            embeds: [embed],
            ...(res.imageAttachment
              ? {
                  files: [
                    new AttachmentBuilder(res.imageAttachment.data, {
                      name: res.imageAttachment.fileName,
                    }),
                  ],
                }
              : {}),
            ...(res.scan
              ? {
                  components: [
                    toDiscordActionRow(res.scan, callId, scanHistoryId),
                  ],
                }
              : {}),
          });
          if (callId !== undefined) {
            await db
              .update(callsTable)
              .set({ messageId: replyMessage.id })
              .where(eq(callsTable.id, callId));
          }
        }
      } catch (err) {
        logger.warn({ err }, "Auto-CA scan failed");
      }
    });

    await client.login(token);
  } catch (err) {
    botStatus = {
      connected: false,
      mode: "offline",
      botTag: null,
      guildCount: 0,
      lastError: "Discord connection could not be established.",
    };
    recordOperationSignal("discord", false, "Discord connection could not be established.");
    logger.error({ err }, "Discord bot failed to connect and is offline.");
  }
}

async function handleSlashInteraction(
  interaction: ChatInputCommandInteraction,
) {
  const cmd = interaction.commandName;
  await interaction.deferReply(
    isPrivateSlashCommand(cmd) ? { flags: MessageFlags.Ephemeral } : {},
  );
  const arg =
    interaction.options.getString("mint") ||
    interaction.options.getString("timeframe") ||
    interaction.options.getString("username") ||
    interaction.options.getString("address") ||
    "";

  try {
    const res = await executeDiscordCommand(`/${cmd} ${arg}`.trim(), {
      discordUserId: interaction.user.id,
      username: interaction.user.username,
      displayName: interaction.user.displayName,
      avatarUrl: interaction.user.displayAvatarURL({ size: 64 }),
      channelId: interaction.channelId,
      guildId: interaction.guildId ?? `discord-dm:${interaction.user.id}`,
    });

    if (res.command === "pnl" && res.imageAttachment) {
      await interaction.editReply({
        files: [
          new AttachmentBuilder(res.imageAttachment.data, {
            name: res.imageAttachment.fileName,
          }),
        ],
      });
    } else if (res.embed) {
      const callId =
        typeof res.data?.callId === "number" ? res.data.callId : undefined;
      const scanHistoryId =
        typeof res.data?.scanId === "number" ? res.data.scanId : undefined;
      const embed = toDiscordJsEmbed(res.embed, res.imageAttachment);
      if (res.scan && interaction.guildId) {
        await addThesesToEmbed(embed, interaction.guildId, res.scan.mint);
      }
      const replyMessage = await interaction.editReply({
        content: res.content,
        embeds: [embed],
        ...(res.imageAttachment
          ? {
              files: [
                new AttachmentBuilder(res.imageAttachment.data, {
                  name: res.imageAttachment.fileName,
                }),
              ],
            }
          : {}),
        ...(res.scan
          ? {
              components: [
                toDiscordActionRow(res.scan, callId, scanHistoryId),
              ],
            }
          : {}),
      });
      if (callId !== undefined && interaction.guildId) {
        await db
          .update(callsTable)
          .set({ messageId: replyMessage.id })
          .where(
            and(
              eq(callsTable.id, callId),
              eq(callsTable.guildId, interaction.guildId),
            ),
          );
      }
    } else {
      await interaction.editReply({
        content: res.content || `Executed /${cmd}`,
      });
    }
  } catch (err) {
    await interaction.editReply({
      content: `Error executing /${cmd}: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}

async function handleScanButton(interaction: ButtonInteraction): Promise<void> {
  const [namespace, action, resourceId, scanHistoryIdText, callIdText] =
    interaction.customId.split(":");
  if (namespace === "call" && action === "thesis") {
    const callId = Number(resourceId);
    if (Number.isInteger(callId) && callId > 0) {
      await openCallThesisModal(interaction, callId);
    }
    return;
  }

  const mint = resourceId;
  if (namespace !== "scan" || !mint || !isValidSolanaAddress(mint)) return;
  if (action === "thesis") {
    await openScanThesisModal(interaction, mint);
    return;
  }

  if (action === "dismiss") {
    const historyId = Number(scanHistoryIdText);
    const callId = Number(callIdText);
    if (!Number.isInteger(historyId) || historyId <= 0) {
      await interaction.reply({
        content: "This scan can no longer be undone.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const [scanRecord] = await db
      .select({
        id: tokenScansTable.id,
        mint: tokenScansTable.mint,
        scannedByDiscordId: tokenScansTable.scannedByDiscordId,
        channelId: tokenScansTable.channelId,
        guildId: tokenScansTable.guildId,
        scannedAt: tokenScansTable.scannedAt,
      })
      .from(tokenScansTable)
      .where(eq(tokenScansTable.id, historyId))
      .limit(1);
    if (
      !scanRecord ||
      scanRecord.mint !== mint ||
      scanRecord.scannedByDiscordId !== interaction.user.id ||
      scanRecord.channelId !== interaction.channelId
    ) {
      await interaction.reply({
        content: "Only the person who started this scan can undo it.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!canDismissScan(scanRecord.scannedAt.getTime())) {
      await interaction.reply({
        content: "Scans can only be undone within 15 seconds.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const historyRemoved = await deleteDismissedScanHistoryEntry({
      scanId: scanRecord.id,
      mint,
      discordUserId: interaction.user.id,
      channelId: interaction.channelId,
      callId:
        Number.isInteger(callId) && callId > 0 ? callId : undefined,
      messageId: interaction.message.id,
    });
    if (!historyRemoved) {
      await interaction.reply({
        content: "This scan or caller record is no longer available.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (Number.isInteger(callId) && callId > 0) {
      try {
        const [callerIdentity] = await db
          .select()
          .from(callersTable)
          .where(eq(callersTable.discordUserId, interaction.user.id))
          .limit(1);
        if (callerIdentity) {
          const groupCaller = await getOrCreateCallerGroupProfile(
            callerIdentity,
            scanRecord.guildId ??
              interaction.guildId ??
              `discord-dm:${interaction.user.id}`,
          );
          await syncCallerEligibility(groupCaller.id);
        }
      } catch (err) {
        logger.warn({ err, callId }, "Could not refresh caller status after dismissal");
      }
    }

    await interaction.reply({
      content: "Scan removed from caller history.",
      flags: MessageFlags.Ephemeral,
    });
    await interaction.message.delete();
    return;
  }

  if (action === "copy") {
    await interaction.reply({
      content: formatCopyCaReply(mint),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === "refresh") {
    await interaction.deferUpdate();
    try {
      const refreshGuildId =
        interaction.guildId ?? `discord-dm:${interaction.user.id}`;
      const result = await recordLiveScanAndCall({
        mint,
        ctx: {
          discordUserId: interaction.user.id,
          username: interaction.user.username,
          displayName: interaction.user.displayName,
          avatarUrl: interaction.user.displayAvatarURL({ size: 64 }),
          channelId: interaction.channelId,
          guildId: refreshGuildId,
        },
      });
      const embed = toDiscordJsEmbed(result.embed);
      await addThesesToEmbed(embed, refreshGuildId, result.scan.mint);
      const replyMessage = await interaction.followUp({
        content: buildDiscordScanHeading(result.scan),
        embeds: [embed],
        components: [
          toDiscordActionRow(result.scan, result.call.id, result.scanHistoryId),
        ],
      });
      await db
        .update(callsTable)
        .set({ messageId: replyMessage.id })
        .where(eq(callsTable.id, result.call.id));
    } catch (err) {
      logger.warn({ err, mint }, "Discord scan refresh failed");
      await interaction.followUp({
        content: "Could not refresh this scan. Try again shortly.",
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}

async function openCallThesisModal(
  interaction: ButtonInteraction,
  callId: number,
): Promise<void> {
  try {
    const [call] = await db
      .select()
      .from(callsTable)
      .where(
        and(
          eq(callsTable.id, callId),
          eq(
            callsTable.guildId,
            interaction.guildId ?? `discord-dm:${interaction.user.id}`,
          ),
        eq(callsTable.messageId, interaction.message.id),
        ),
      )
      .limit(1);
    if (!call) {
      await interaction.reply({
        content: "That call could not be found in this server.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const submission = await getCallThesisForUser(
      interaction.message.id,
      interaction.user.id,
    );
    const input = new TextInputBuilder()
      .setCustomId("thesis")
      .setLabel("Your coin thesis")
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder("Catalysts, risks, or what would invalidate your thesis")
      .setMinLength(1)
      .setMaxLength(1000)
      .setRequired(true);
    if (submission) input.setValue(submission.thesis);

    const modal = new ModalBuilder()
      .setCustomId(
        `thesis:submit:call:${callId}:${interaction.message.id}`,
      )
      .setTitle(submission ? "Update your thesis" : "Add your thesis")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(input),
      );
    await interaction.showModal(modal);
  } catch (err) {
    logger.warn({ err, callId }, "Could not open call thesis modal");
    await interaction.reply({
      content: "Could not open the thesis form. Try again shortly.",
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function openScanThesisModal(
  interaction: ButtonInteraction,
  mint: string,
): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({
        content: "Theses can only be submitted from a server scan.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const [scan] = await db
      .select({
        name: tokenScansTable.name,
        symbol: tokenScansTable.symbol,
      })
      .from(tokenScansTable)
      .where(eq(tokenScansTable.mint, mint))
      .orderBy(desc(tokenScansTable.scannedAt))
      .limit(1);
    if (!scan) {
      await interaction.reply({
        content: "I couldn't find the scan for this coin.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const submission = await getCallThesisForUser(
      interaction.message.id,
      interaction.user.id,
    );
    const input = new TextInputBuilder()
      .setCustomId("thesis")
      .setLabel("Your coin thesis")
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder("Catalysts, risks, or what would invalidate your thesis")
      .setMinLength(1)
      .setMaxLength(1000)
      .setRequired(true);
    if (submission) input.setValue(submission.thesis);

    const modal = new ModalBuilder()
      .setCustomId(
        `thesis:submit:scan:${mint}:${interaction.message.id}`,
      )
      .setTitle(submission ? "Update your thesis" : "Add your thesis")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(input),
      );
    await interaction.showModal(modal);
  } catch (err) {
    logger.warn({ err, mint }, "Could not open scan thesis modal");
    await interaction.reply({
      content: "Could not open the thesis form. Try again shortly.",
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleThesisModalSubmit(
  interaction: ModalSubmitInteraction,
): Promise<void> {
  const [namespace, action, targetType, rawTargetId, parentMessageId] =
    interaction.customId.split(":");
  if (
    namespace !== "thesis" ||
    action !== "submit" ||
    (targetType !== "call" && targetType !== "scan")
  ) {
    return;
  }

  const guildId = interaction.guildId;
  const channelId = interaction.channelId;
  const thesis = interaction.fields.getTextInputValue("thesis").trim();
  if (!guildId || !channelId || !parentMessageId || !thesis) {
    await interaction.reply({
      content: "The scan or thesis text is invalid. Nothing was saved.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    let callId: number | null = null;
    let mint: string;
    let symbol: string;
    let name: string;
    let targetChannelId = channelId;

    if (targetType === "call") {
      callId = Number(rawTargetId);
      if (!Number.isInteger(callId) || callId <= 0) {
        await interaction.reply({
          content: "That call reference is invalid. Nothing was saved.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const [call] = await db
        .select()
        .from(callsTable)
        .where(
          and(
            eq(callsTable.id, callId),
            eq(callsTable.guildId, guildId),
            eq(callsTable.messageId, parentMessageId),
          ),
        )
        .limit(1);
      if (!call) {
        await interaction.reply({
          content: "That call could not be found in this server. Nothing was saved.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      mint = call.mint;
      symbol = call.symbol;
      name = call.name;
      targetChannelId = call.channelId;
    } else {
      mint = rawTargetId ?? "";
      if (!isValidSolanaAddress(mint)) {
        await interaction.reply({
          content: "That scan reference is invalid. Nothing was saved.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const [scan] = await db
        .select({
          symbol: tokenScansTable.symbol,
          name: tokenScansTable.name,
        })
        .from(tokenScansTable)
        .where(eq(tokenScansTable.mint, mint))
        .orderBy(desc(tokenScansTable.scannedAt))
        .limit(1);
      if (!scan) {
        await interaction.reply({
          content: "I couldn't find the scan for this coin. Nothing was saved.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      symbol = scan.symbol;
      name = scan.name;
    }

    const saved = await upsertCallThesis({
      callId,
      guildId,
      channelId: targetChannelId,
      parentMessageId,
      mint,
      symbol,
      name,
      discordUserId: interaction.user.id,
      username: interaction.user.username,
      displayName: interaction.user.displayName,
      thesis,
    });
    if (!saved) {
      await interaction.reply({
        content: "That scan could not be found in this server. Nothing was saved.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    let publicMessageId: string;
    try {
      publicMessageId = await postThesisUnderMessage(
        interaction,
        targetChannelId,
        parentMessageId,
        symbol,
        thesis,
        saved.previous?.publicMessageId ?? null,
      );
      await updateCallThesisPublicMessage(saved.submission.id, publicMessageId);
    } catch (err) {
      logger.warn({ err, callId, mint }, "Thesis saved but could not be posted");
      await interaction.reply({
        content: "Your thesis was saved for review, but I couldn't post it under the coin alert.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    try {
      await updateParentMessageThesisEmbed(
        interaction.client,
        targetChannelId,
        parentMessageId,
        guildId,
        mint,
      );
    } catch (err) {
      logger.warn({ err, callId, mint }, "Thesis reply posted but embed update failed");
      await interaction.reply({
        content: "Your thesis is posted under the alert and saved for review, but I couldn't update the embed.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      content: "Your thesis is shown on the embed, posted under the alert, and saved for review.",
      flags: MessageFlags.Ephemeral,
    });
  } catch (err) {
    logger.error({ err, rawTargetId }, "Failed to save coin thesis");
    await interaction.reply({
      content: "Could not save your thesis. Try again shortly.",
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function postThesisUnderMessage(
  interaction: ModalSubmitInteraction,
  channelId: string,
  parentMessageId: string,
  symbol: string,
  thesis: string,
  existingPublicMessageId: string | null,
): Promise<string> {
  const channel = await interaction.client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !("messages" in channel)) {
    throw new Error("The call channel cannot receive messages.");
  }

  const parentMessage = await channel.messages.fetch(parentMessageId);
  const content = `📝 **${symbol} thesis by ${interaction.user.displayName}**\n${thesis}`;
  if (existingPublicMessageId) {
    try {
      const previousPost = await channel.messages.fetch(existingPublicMessageId);
      const editedPost = await previousPost.edit({
        content,
        allowedMentions: { parse: [] },
      });
      return editedPost.id;
    } catch {
      // Recreate the public reply if the original post was deleted.
    }
  }

  const post = await parentMessage.reply({
    content,
    allowedMentions: { parse: [] },
  });
  return post.id;
}

async function addThesesToEmbed(
  embed: EmbedBuilder,
  guildId: string,
  mint: string,
): Promise<void> {
  const submissions = await listLatestCallThesesForCoin(guildId, mint);
  const embedData = embed.toJSON();
  const existingFields = (embedData.fields ?? []).filter(
    (field) => !field.name.startsWith("📝 Thesis ·"),
  );
  const baseCharacters =
    (embedData.title?.length ?? 0) +
    (embedData.description?.length ?? 0) +
    (embedData.footer?.text?.length ?? 0) +
    (embedData.author?.name?.length ?? 0) +
    existingFields.reduce(
      (total, field) => total + field.name.length + field.value.length,
      0,
    );
  let remainingCharacters = Math.max(0, 6000 - baseCharacters);
  const thesisFields = [];

  for (const submission of submissions) {
    if (existingFields.length + thesisFields.length >= 25) break;
    const fieldName =
      `📝 Thesis · ${escapeMarkdown(submission.submitterDisplayName)} (@${escapeMarkdown(submission.submitterUsername)})`.slice(
        0,
        256,
      );
    const valueLimit = Math.min(1024, remainingCharacters - fieldName.length);
    if (valueLimit <= 0) break;
    const escapedThesis = escapeMarkdown(submission.thesis);
    const fieldValue =
      escapedThesis.length > valueLimit
        ? `${escapedThesis.slice(0, Math.max(0, valueLimit - 1))}…`
        : escapedThesis;
    thesisFields.push({
      name: fieldName,
      value: fieldValue,
      inline: false,
    });
    remainingCharacters -= fieldName.length + fieldValue.length;
  }

  embed.setFields([...existingFields, ...thesisFields]);
}

async function updateParentMessageThesisEmbed(
  client: Client,
  channelId: string,
  parentMessageId: string,
  guildId: string,
  mint: string,
): Promise<void> {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !("messages" in channel)) {
    throw new Error("The coin alert channel cannot receive messages.");
  }
  const parentMessage = await channel.messages.fetch(parentMessageId);
  const sourceEmbed = parentMessage.embeds[0];
  if (!sourceEmbed) throw new Error("The coin alert has no embed to update.");

  const embed = new EmbedBuilder(sourceEmbed.toJSON());
  await addThesesToEmbed(embed, guildId, mint);
  await parentMessage.edit({ embeds: [embed] });
}
