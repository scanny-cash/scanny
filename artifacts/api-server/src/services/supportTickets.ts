/**
 * Private support tickets.
 *
 * A member presses the "Open a ticket" button on a support panel and gets a
 * private channel that only they and the support team can see, so questions
 * stop arriving as direct messages.
 *
 * The server owner controls who the support team is: tickets are created inside
 * the ticket category and take that category's permissions, so whoever can see
 * the category can see every ticket. The bot only adds the member who opened it.
 *
 * Server setup (no database tables, no required environment variables):
 *   - a private category whose name contains "ticket" (or
 *     SUPPORT_TICKET_CATEGORY_ID), hidden from @everyone, where the bot has
 *     View Channel, Send Messages, Manage Channels and Manage Permissions;
 *   - optionally a channel named "ticket-log" (or SUPPORT_TICKET_LOG_CHANNEL_ID)
 *     that receives one line when a ticket is opened or closed. Ticket contents
 *     are never copied there.
 *
 * Ticket state lives in the channel topic, so it survives restarts.
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  OverwriteType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ButtonInteraction,
  type CategoryChannel,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type TextChannel,
} from "discord.js";
import { logger } from "../lib/logger";
import { BOT_COLORS } from "./botPresentation";

export const TICKET_BUTTON_IDS = {
  create: "ticket:create",
  close: "ticket:close",
} as const;

export const TICKET_PANEL_COMMAND_NAME = "ticketpanel";
export const TICKET_COMMAND_NAME = "ticket";

export const TICKET_PANEL_TITLE = "Scanny Support";
export const TICKET_PANEL_DESCRIPTION =
  "Open a private ticket to speak with staff. One open ticket per person. Never share a seed phrase or private key.";

const TICKET_TOPIC_PREFIX = "Scanny support ticket";
const CHANNEL_NAME_LIMIT = 90;

/** What the member who opens a ticket is allowed to do inside it. */
const REQUESTER_OPEN_PERMISSIONS = {
  ViewChannel: true,
  SendMessages: true,
  EmbedLinks: true,
  AttachFiles: true,
  ReadMessageHistory: true,
} as const;

const REQUESTER_CLOSED_PERMISSIONS = {
  ViewChannel: true,
  ReadMessageHistory: true,
  SendMessages: false,
  AddReactions: false,
} as const;

/** What the bot needs in the ticket category for tickets to work. */
const BOT_CATEGORY_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageRoles,
] as const;

export type TicketStatus = "open" | "closed";

export interface TicketTopic {
  requesterId: string;
  status: TicketStatus;
}

export function isTicketButtonId(customId: string): boolean {
  return (
    customId === TICKET_BUTTON_IDS.create ||
    customId === TICKET_BUTTON_IDS.close
  );
}

export function buildTicketTopic(ticket: TicketTopic): string {
  return `${TICKET_TOPIC_PREFIX} | requester:${ticket.requesterId} | status:${ticket.status}`;
}

export function parseTicketTopic(
  topic: string | null | undefined,
): TicketTopic | null {
  if (!topic || !topic.startsWith(TICKET_TOPIC_PREFIX)) return null;
  const requester = /\brequester:(\d{5,25})\b/.exec(topic);
  const status = /\bstatus:(open|closed)\b/.exec(topic);
  if (!requester || !status) return null;
  return {
    requesterId: requester[1]!,
    status: status[1] as TicketStatus,
  };
}

/** Discord channel names: lowercase letters, digits and dashes. */
export function buildTicketChannelName(
  username: string,
  userId: string,
  status: TicketStatus = "open",
): string {
  // Runs of anything else collapse to one dash, so at most one dash can sit
  // at either end; trimming it needs no backtracking pattern.
  const slug = trimDash(
    username
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-"),
  );
  const prefix = status === "open" ? "ticket" : "closed";
  const name = `${prefix}-${slug || userId.slice(-6)}`;
  return trimDash(name.slice(0, CHANNEL_NAME_LIMIT));
}

function trimDash(value: string): string {
  const start = value.startsWith("-") ? 1 : 0;
  const end = value.endsWith("-") && value.length > start ? value.length - 1 : value.length;
  return value.slice(start, end);
}

interface NamedChannel {
  id: string;
  name: string;
  rawPosition?: number;
}

/** The configured category, else the first one whose name mentions tickets. */
export function pickTicketCategory<T extends NamedChannel>(
  categories: T[],
  configuredId?: string,
): T | null {
  if (configuredId) {
    return categories.find((category) => category.id === configuredId) ?? null;
  }
  return (
    [...categories]
      .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
      .find((category) => /ticket/i.test(category.name)) ?? null
  );
}

export function pickTicketLogChannel<T extends NamedChannel>(
  textChannels: T[],
  configuredId?: string,
): T | null {
  if (configuredId) {
    return textChannels.find((channel) => channel.id === configuredId) ?? null;
  }
  return (
    textChannels.find((channel) => /^ticket-logs?$/i.test(channel.name)) ?? null
  );
}

export function buildTicketPanelMessage() {
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(BOT_COLORS.help)
        .setTitle(TICKET_PANEL_TITLE)
        .setDescription(TICKET_PANEL_DESCRIPTION),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(TICKET_BUTTON_IDS.create)
          .setLabel("Open a ticket")
          .setStyle(ButtonStyle.Primary),
      ),
    ],
  };
}

function buildCloseRow(disabled = false): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(TICKET_BUTTON_IDS.close)
      .setLabel(disabled ? "Ticket closed" : "Close ticket")
      .setEmoji("🔒")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
  );
}

export function buildTicketWelcomeMessage(input: {
  requesterId: string;
  staffRoleIds: string[];
}) {
  const mentions = [
    `<@${input.requesterId}>`,
    ...input.staffRoleIds.map((roleId) => `<@&${roleId}>`),
  ];
  return {
    content: mentions.join(" "),
    allowedMentions: {
      users: [input.requesterId],
      roles: input.staffRoleIds,
    },
    embeds: [
      new EmbedBuilder()
        .setColor(BOT_COLORS.help)
        .setTitle("Support ticket")
        .setDescription(
          [
            "Tell us what you need help with and staff will answer here. Only you and the support team can see this channel.",
            "**Staff will never message you first and will never ask for a seed phrase or private key.** Do not post either one, here or anywhere.",
            "Press **Close ticket** when you are done.",
          ].join("\n\n"),
        ),
    ],
    components: [buildCloseRow()],
  };
}

export const TICKET_PANEL_COMMAND = new SlashCommandBuilder()
  .setName(TICKET_PANEL_COMMAND_NAME)
  .setDescription("Post the support ticket panel in this channel (server managers only)")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setContexts(InteractionContextType.Guild);

/**
 * `/ticket` does the same thing as the panel button. It is registered per
 * server, only where tickets are set up, so it does not appear in servers
 * that do not use them.
 */
export const TICKET_COMMAND = new SlashCommandBuilder()
  .setName(TICKET_COMMAND_NAME)
  .setDescription("Open a private support ticket with staff")
  .setContexts(InteractionContextType.Guild);

function resolveTicketCategory(guild: Guild): CategoryChannel | null {
  const categories = [...guild.channels.cache.values()].filter(
    (channel): channel is CategoryChannel =>
      channel.type === ChannelType.GuildCategory,
  );
  return pickTicketCategory(
    categories,
    process.env["SUPPORT_TICKET_CATEGORY_ID"]?.trim() || undefined,
  );
}

function resolveTicketLogChannel(guild: Guild): TextChannel | null {
  const textChannels = [...guild.channels.cache.values()].filter(
    (channel): channel is TextChannel => channel.type === ChannelType.GuildText,
  );
  return pickTicketLogChannel(
    textChannels,
    process.env["SUPPORT_TICKET_LOG_CHANNEL_ID"]?.trim() || undefined,
  );
}

async function postTicketLog(guild: Guild, line: string): Promise<void> {
  const logChannel = resolveTicketLogChannel(guild);
  if (!logChannel) return;
  try {
    await logChannel.send({ content: line, allowedMentions: { parse: [] } });
  } catch (err) {
    logger.warn({ err, guildId: guild.id }, "Could not write to the ticket log");
  }
}

/** Roles the server owner gave access to the ticket category. */
function staffRoleIds(category: CategoryChannel, guild: Guild): string[] {
  return [...category.permissionOverwrites.cache.values()]
    .filter(
      (overwrite) =>
        overwrite.type === OverwriteType.Role &&
        overwrite.id !== guild.id &&
        overwrite.allow.has(PermissionFlagsBits.ViewChannel) &&
        guild.roles.cache.get(overwrite.id)?.managed === false,
    )
    .map((overwrite) => overwrite.id);
}

function isTicketChannelIn(
  channel: { type: ChannelType; parentId?: string | null },
  category: CategoryChannel,
): channel is TextChannel {
  return (
    channel.type === ChannelType.GuildText && channel.parentId === category.id
  );
}

function findOpenTicket(
  guild: Guild,
  category: CategoryChannel,
  requesterId: string,
): TextChannel | null {
  for (const channel of guild.channels.cache.values()) {
    if (!isTicketChannelIn(channel, category)) continue;
    const ticket = parseTicketTopic(channel.topic);
    if (ticket?.status === "open" && ticket.requesterId === requesterId) {
      return channel;
    }
  }
  return null;
}

/** True for open and closed ticket channels alike. */
export function isSupportTicketChannel(channel: unknown): boolean {
  if (!channel || typeof channel !== "object" || !("topic" in channel)) {
    return false;
  }
  const topic = (channel as { topic?: unknown }).topic;
  return typeof topic === "string" && parseTicketTopic(topic) !== null;
}

const NOT_SET_UP =
  "Support tickets are not set up in this server yet. Please ask a moderator for help.";
const OPEN_FAILED =
  "I couldn't open your ticket. Please let a moderator know so they can look into it.";

/** Stops a double click from creating two tickets for one member. */
const ticketsBeingOpened = new Set<string>();

async function openTicket(
  interaction: ButtonInteraction | ChatInputCommandInteraction,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!interaction.inCachedGuild()) {
    await interaction.editReply("Tickets can only be opened inside a server.");
    return;
  }
  const { guild, user } = interaction;
  const category = resolveTicketCategory(guild);
  if (!category) {
    await interaction.editReply(NOT_SET_UP);
    return;
  }

  let me: GuildMember;
  try {
    me = guild.members.me ?? (await guild.members.fetchMe());
  } catch (err) {
    logger.warn({ err, guildId: guild.id }, "Could not resolve the bot member for tickets");
    await interaction.editReply(OPEN_FAILED);
    return;
  }

  // A ticket takes the category's permissions, so a category that everyone can
  // see would make every ticket public. Refuse rather than leak a conversation.
  if (
    category
      .permissionsFor(guild.roles.everyone)
      .has(PermissionFlagsBits.ViewChannel)
  ) {
    logger.warn(
      { guildId: guild.id, categoryId: category.id },
      "Ticket category is visible to @everyone; refusing to open a ticket",
    );
    await interaction.editReply(NOT_SET_UP);
    return;
  }
  if (!category.permissionsFor(me).has(BOT_CATEGORY_PERMISSIONS)) {
    logger.warn(
      { guildId: guild.id, categoryId: category.id },
      "Bot lacks View Channel, Send Messages, Manage Channels or Manage Permissions in the ticket category",
    );
    await interaction.editReply(NOT_SET_UP);
    return;
  }

  const lockKey = `${guild.id}:${user.id}`;
  if (ticketsBeingOpened.has(lockKey)) {
    await interaction.editReply("Your ticket is already being opened.");
    return;
  }
  ticketsBeingOpened.add(lockKey);
  try {
    const existing = findOpenTicket(guild, category, user.id);
    if (existing) {
      await interaction.editReply(
        `You already have an open ticket: <#${existing.id}>`,
      );
      return;
    }

    let channel: TextChannel;
    try {
      // No overwrites are sent, so the channel starts with the category's.
      channel = await guild.channels.create({
        name: buildTicketChannelName(user.username, user.id),
        type: ChannelType.GuildText,
        parent: category.id,
        topic: buildTicketTopic({ requesterId: user.id, status: "open" }),
        reason: `Support ticket opened by ${user.username} (${user.id})`,
      });
    } catch (err) {
      logger.error({ err, guildId: guild.id }, "Could not create a ticket channel");
      await interaction.editReply(OPEN_FAILED);
      await postTicketLog(
        guild,
        `Ticket could not be opened for <@${user.id}> (${user.id}). The ticket category may be full or the bot may be missing permissions.`,
      );
      return;
    }

    try {
      // Check the channel that actually exists before letting anyone in.
      if (
        channel
          .permissionsFor(guild.roles.everyone)
          .has(PermissionFlagsBits.ViewChannel) ||
        !channel.permissionsFor(me).has(BOT_CATEGORY_PERMISSIONS)
      ) {
        throw new Error("New ticket channel did not take the category's permissions");
      }
      await channel.permissionOverwrites.create(
        user.id,
        REQUESTER_OPEN_PERMISSIONS,
        {
          type: OverwriteType.Member,
          reason: "Support ticket requester",
        },
      );
      await channel.send(
        buildTicketWelcomeMessage({
          requesterId: user.id,
          staffRoleIds: staffRoleIds(category, guild),
        }),
      );
    } catch (err) {
      logger.error(
        { err, guildId: guild.id, channelId: channel.id },
        "Ticket channel setup failed; removing the channel",
      );
      await channel.delete("Support ticket setup failed").catch((deleteErr) =>
        logger.error(
          { err: deleteErr, guildId: guild.id, channelId: channel.id },
          "Could not remove a ticket channel after its setup failed",
        ),
      );
      await interaction.editReply(OPEN_FAILED);
      return;
    }

    await interaction.editReply(`Your ticket is open: <#${channel.id}>`);
    await postTicketLog(
      guild,
      `Ticket opened: <#${channel.id}> · requester <@${user.id}> (${user.id})`,
    );
  } finally {
    ticketsBeingOpened.delete(lockKey);
  }
}

async function closeTicket(interaction: ButtonInteraction): Promise<void> {
  const channel = interaction.channel;
  const ticket =
    interaction.inCachedGuild() &&
    channel?.type === ChannelType.GuildText
      ? parseTicketTopic(channel.topic)
      : null;
  if (
    !interaction.inCachedGuild() ||
    channel?.type !== ChannelType.GuildText ||
    !ticket
  ) {
    await interaction.reply({
      content: "This is not a support ticket.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (ticket.status === "closed") {
    await interaction.reply({
      content: "This ticket is already closed.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const { guild, user } = interaction;
  await interaction.deferUpdate();
  const closedName = channel.name.replace(/^ticket-/, "closed-");
  try {
    // The topic is what marks a ticket closed, so it goes first: once it is
    // written the requester can open a new ticket. One edit covers the topic
    // and the name because Discord rate-limits those changes per channel.
    await channel.edit({
      name: closedName,
      topic: buildTicketTopic({
        requesterId: ticket.requesterId,
        status: "closed",
      }),
      reason: `Support ticket closed by ${user.username} (${user.id})`,
    });
  } catch (err) {
    logger.error(
      { err, guildId: guild.id, channelId: channel.id },
      "Could not close a support ticket",
    );
    await interaction.followUp({
      content: "I couldn't close this ticket. Please let a moderator know.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Read-only for the requester: the conversation stays for staff to review.
  let readOnly = true;
  try {
    await channel.permissionOverwrites.edit(
      ticket.requesterId,
      REQUESTER_CLOSED_PERMISSIONS,
      {
        type: OverwriteType.Member,
        reason: `Support ticket closed by ${user.username} (${user.id})`,
      },
    );
  } catch (err) {
    readOnly = false;
    logger.warn(
      { err, guildId: guild.id, channelId: channel.id },
      "Closed a support ticket but could not make it read-only",
    );
  }

  await interaction
    .editReply({ components: [buildCloseRow(true)] })
    .catch(() => undefined);
  await channel
    .send({
      content: `🔒 Ticket closed by <@${user.id}>.${readOnly ? " This channel is now read-only." : ""} Open a new ticket if you need more help.`,
      allowedMentions: { parse: [] },
    })
    .catch(() => undefined);
  await postTicketLog(
    guild,
    `Ticket closed: <#${channel.id}> · requester <@${ticket.requesterId}> (${ticket.requesterId}) · closed by <@${user.id}> (${user.id})`,
  );
}

/** Returns true when the button belonged to the ticket system. */
export async function handleSupportTicketButton(
  interaction: ButtonInteraction,
): Promise<boolean> {
  if (!isTicketButtonId(interaction.customId)) return false;
  try {
    if (interaction.customId === TICKET_BUTTON_IDS.create) {
      await openTicket(interaction);
    } else {
      await closeTicket(interaction);
    }
  } catch (err) {
    // Never let a ticket failure reach the gateway listener unhandled.
    logger.error(
      { err, guildId: interaction.guildId, customId: interaction.customId },
      "Support ticket button failed",
    );
  }
  return true;
}

/** `/ticket`: open a ticket without going to the panel. */
export async function handleTicketCommand(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  try {
    await openTicket(interaction);
  } catch (err) {
    logger.error(
      { err, guildId: interaction.guildId },
      "Support ticket command failed",
    );
  }
}

/** Adds `/ticket` to one server. Safe to repeat: Discord replaces by name. */
async function registerTicketCommand(guild: Guild): Promise<boolean> {
  try {
    await guild.commands.create(TICKET_COMMAND.toJSON());
    return true;
  } catch (err) {
    logger.warn(
      { err, guildId: guild.id },
      "Could not register the /ticket command in a server",
    );
    return false;
  }
}

/**
 * Registers `/ticket` in every server that has a ticket category. Called once
 * the bot is connected. Returns the ids of the servers it was registered in.
 */
export async function syncTicketCommands(
  guilds: Iterable<Guild>,
): Promise<string[]> {
  const registered: string[] = [];
  for (const guild of guilds) {
    if (!resolveTicketCategory(guild)) continue;
    if (await registerTicketCommand(guild)) registered.push(guild.id);
  }
  return registered;
}

export async function handleTicketPanelCommand(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (
    !interaction.inCachedGuild() ||
    !interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)
  ) {
    await interaction.reply({
      content: "Only members who can manage this server can post the ticket panel.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const channel = interaction.channel;
  if (channel?.type !== ChannelType.GuildText) {
    await interaction.reply({
      content: "Run this in the text channel where the ticket panel should appear.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!resolveTicketCategory(interaction.guild)) {
    await interaction.editReply(
      'Create a private category with "ticket" in its name first, and give me View Channel, Send Messages, Manage Channels and Manage Permissions in it.',
    );
    return;
  }
  try {
    await channel.send(buildTicketPanelMessage());
    // A server that sets tickets up after the bot started gets /ticket now
    // instead of at the next restart.
    const hasCommand = await registerTicketCommand(interaction.guild);
    await interaction.editReply(
      hasCommand
        ? "Ticket panel posted. Members can also use `/ticket`."
        : "Ticket panel posted.",
    );
  } catch (err) {
    logger.warn(
      { err, guildId: interaction.guildId, channelId: channel.id },
      "Could not post the ticket panel",
    );
    await interaction.editReply(
      "I couldn't post here. Check that I can send messages and embeds in this channel.",
    );
  }
}
