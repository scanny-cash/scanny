import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChannelType,
  OverwriteType,
  PermissionFlagsBits,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";

vi.mock("../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  TICKET_BUTTON_IDS,
  TICKET_PANEL_COMMAND,
  buildTicketChannelName,
  buildTicketPanelMessage,
  buildTicketTopic,
  buildTicketWelcomeMessage,
  TICKET_COMMAND,
  handleSupportTicketButton,
  handleTicketCommand,
  handleTicketPanelCommand,
  syncTicketCommands,
  isSupportTicketChannel,
  isTicketButtonId,
  parseTicketTopic,
  pickTicketCategory,
  pickTicketLogChannel,
} from "../services/supportTickets";

const GUILD_ID = "100000000000000001";
const CATEGORY_ID = "200000000000000001";
const LOG_ID = "300000000000000001";
const STAFF_ROLE = "400000000000000001";
const ADMIN_ROLE = "400000000000000002";
const BOT_ROLE = "400000000000000003";
const BOT_USER = "500000000000000001";
const ALICE = "600000000000000001";
const BOB = "600000000000000002";

const has = (value: boolean) => ({ has: () => value });

interface FakeOptions {
  categoryName?: string;
  categoryPublic?: boolean;
  botCanManage?: boolean;
  /** Whether a new channel starts with the category's permissions. */
  inherits?: boolean;
  createFails?: boolean;
  overwriteFails?: boolean;
  commandRegistrationFails?: boolean;
  withLog?: boolean;
  withCategory?: boolean;
}

function createServer(options: FakeOptions = {}) {
  const everyone = { id: GUILD_ID, kind: "everyone" };
  const me = { id: BOT_USER, kind: "me" };
  const channels = new Map<string, any>();
  const created: any[] = [];
  let nextId = 700000000000000000n;

  const permissionsFor = (isPublic: boolean, botOk: boolean) => (target: any) =>
    target === everyone ? has(isPublic) : has(botOk);

  const category = {
    id: CATEGORY_ID,
    name: options.categoryName ?? "🎫 PRIVATE TICKETS",
    type: ChannelType.GuildCategory,
    rawPosition: 3,
    permissionsFor: permissionsFor(
      options.categoryPublic ?? false,
      options.botCanManage ?? true,
    ),
    permissionOverwrites: {
      cache: new Map<string, any>([
        [GUILD_ID, { id: GUILD_ID, type: OverwriteType.Role, allow: has(false) }],
        [STAFF_ROLE, { id: STAFF_ROLE, type: OverwriteType.Role, allow: has(true) }],
        [ADMIN_ROLE, { id: ADMIN_ROLE, type: OverwriteType.Role, allow: has(true) }],
        [BOT_ROLE, { id: BOT_ROLE, type: OverwriteType.Role, allow: has(true) }],
        [BOT_USER, { id: BOT_USER, type: OverwriteType.Member, allow: has(true) }],
      ]),
    },
  };
  if (options.withCategory !== false) channels.set(category.id, category);

  const log = {
    id: LOG_ID,
    name: "ticket-log",
    type: ChannelType.GuildText,
    parentId: "other",
    topic: "Private support lifecycle log.",
    send: vi.fn(async (..._args: any[]) => undefined),
  };
  if (options.withLog !== false) channels.set(log.id, log);

  function makeTicketChannel(init: { name: string; topic: string | null; parent: string }) {
    const inherits = options.inherits ?? true;
    const channel: any = {
      id: String((nextId += 1n)),
      name: init.name,
      topic: init.topic,
      type: ChannelType.GuildText,
      parentId: init.parent,
      deleted: false,
      permissionsFor: permissionsFor(!inherits, inherits),
      permissionOverwrites: {
        create: vi.fn(async () => {
          if (options.overwriteFails) throw new Error("Missing Permissions");
        }),
        edit: vi.fn(async (..._args: any[]) => undefined),
      },
      send: vi.fn(async (..._args: any[]) => undefined),
      edit: vi.fn(async (changes: { name?: string; topic?: string }) => {
        if (changes.name !== undefined) channel.name = changes.name;
        if (changes.topic !== undefined) channel.topic = changes.topic;
        return channel;
      }),
      delete: vi.fn(async () => {
        channel.deleted = true;
        channels.delete(channel.id);
      }),
    };
    channels.set(channel.id, channel);
    return channel;
  }

  const guild = {
    id: GUILD_ID,
    roles: {
      everyone,
      cache: new Map<string, any>([
        [STAFF_ROLE, { id: STAFF_ROLE, managed: false }],
        [ADMIN_ROLE, { id: ADMIN_ROLE, managed: false }],
        [BOT_ROLE, { id: BOT_ROLE, managed: true }],
      ]),
    },
    members: { me, fetchMe: vi.fn(async (..._args: any[]) => me) },
    commands: {
      create: vi.fn(async (..._args: any[]) => {
        if (options.commandRegistrationFails) throw new Error("Missing Access");
      }),
    },
    channels: {
      cache: channels,
      create: vi.fn(async (init: any) => {
        if (options.createFails) throw new Error("Maximum number of channels in category reached");
        created.push(init);
        return makeTicketChannel(init);
      }),
    },
  };

  return { guild, category, log, channels, created, makeTicketChannel };
}

function buttonInteraction(input: {
  customId: string;
  userId?: string;
  username?: string;
  guild?: any;
  channel?: any;
}) {
  const interaction = {
    customId: input.customId,
    user: { id: input.userId ?? ALICE, username: input.username ?? "alice" },
    guild: input.guild ?? null,
    guildId: input.guild?.id ?? null,
    channel: input.channel ?? null,
    inCachedGuild: () => Boolean(input.guild),
    deferReply: vi.fn(async (..._args: any[]) => undefined),
    editReply: vi.fn(async (..._args: any[]) => undefined),
    reply: vi.fn(async (..._args: any[]) => undefined),
    deferUpdate: vi.fn(async (..._args: any[]) => undefined),
    followUp: vi.fn(async (..._args: any[]) => undefined),
  };
  return interaction;
}

const run = (interaction: unknown) =>
  handleSupportTicketButton(interaction as ButtonInteraction);

function lastReply(interaction: { editReply: any }): string {
  const arg = interaction.editReply.mock.calls.at(-1)?.[0];
  return typeof arg === "string" ? arg : JSON.stringify(arg);
}

beforeEach(() => {
  vi.unstubAllEnvs();
});

describe("ticket topic", () => {
  it("round-trips the requester and status", () => {
    const topic = buildTicketTopic({ requesterId: ALICE, status: "open" });

    expect(parseTicketTopic(topic)).toEqual({ requesterId: ALICE, status: "open" });
    expect(
      parseTicketTopic(buildTicketTopic({ requesterId: ALICE, status: "closed" })),
    ).toEqual({ requesterId: ALICE, status: "closed" });
  });

  it("ignores channels that are not tickets", () => {
    expect(parseTicketTopic(null)).toBeNull();
    expect(parseTicketTopic("")).toBeNull();
    expect(parseTicketTopic("Private support lifecycle log.")).toBeNull();
    expect(parseTicketTopic(`requester:${ALICE} | status:open`)).toBeNull();
    expect(parseTicketTopic("Scanny support ticket | requester:abc | status:open")).toBeNull();
    expect(parseTicketTopic(`Scanny support ticket | requester:${ALICE}`)).toBeNull();
  });

  it("recognises ticket channels by topic", () => {
    const topic = buildTicketTopic({ requesterId: ALICE, status: "closed" });

    expect(isSupportTicketChannel({ topic })).toBe(true);
    expect(isSupportTicketChannel({ topic: "general chat" })).toBe(false);
    expect(isSupportTicketChannel({ topic: null })).toBe(false);
    expect(isSupportTicketChannel({})).toBe(false);
    expect(isSupportTicketChannel(null)).toBe(false);
  });
});

describe("ticket channel names", () => {
  it("makes a Discord-safe name from the username", () => {
    expect(buildTicketChannelName("Mister.P_69", ALICE)).toBe("ticket-mister-p-69");
    expect(buildTicketChannelName("  Ünï Cödé  ", ALICE)).toBe("ticket-uni-code");
    expect(buildTicketChannelName("alice", ALICE, "closed")).toBe("closed-alice");
  });

  it("falls back to the user id when nothing usable is left", () => {
    expect(buildTicketChannelName("🔥🔥", ALICE)).toBe("ticket-000001");
    expect(buildTicketChannelName("", ALICE)).toBe("ticket-000001");
  });

  it("stays inside Discord's length limit", () => {
    const name = buildTicketChannelName("a".repeat(300), ALICE);

    expect(name.length).toBeLessThanOrEqual(90);
    expect(name.startsWith("ticket-aaa")).toBe(true);
  });
});

describe("channel discovery", () => {
  const categories = [
    { id: "1", name: "SUPPORT", rawPosition: 2 },
    { id: "2", name: "🎫 PRIVATE TICKETS", rawPosition: 3 },
    { id: "3", name: "old tickets", rawPosition: 9 },
  ];

  it("finds the first category that mentions tickets", () => {
    expect(pickTicketCategory(categories)?.id).toBe("2");
    expect(pickTicketCategory([{ id: "1", name: "SUPPORT" }])).toBeNull();
  });

  it("uses the configured category and nothing else", () => {
    expect(pickTicketCategory(categories, "3")?.id).toBe("3");
    expect(pickTicketCategory(categories, "missing")).toBeNull();
  });

  it("finds the ticket log by name or configured id", () => {
    const channels = [
      { id: "1", name: "open-a-ticket" },
      { id: "2", name: "ticket-log" },
      { id: "3", name: "staff-chat" },
    ];

    expect(pickTicketLogChannel(channels)?.id).toBe("2");
    expect(pickTicketLogChannel(channels, "3")?.id).toBe("3");
    expect(pickTicketLogChannel([{ id: "1", name: "open-a-ticket" }])).toBeNull();
  });
});

describe("panel and welcome messages", () => {
  it("only claims its own buttons", async () => {
    expect(isTicketButtonId(TICKET_BUTTON_IDS.create)).toBe(true);
    expect(isTicketButtonId(TICKET_BUTTON_IDS.close)).toBe(true);
    expect(isTicketButtonId("scan:copy:abc")).toBe(false);

    const other = buttonInteraction({ customId: "scan:copy:abc" });
    expect(await run(other)).toBe(false);
    expect(other.deferReply).not.toHaveBeenCalled();
    expect(other.reply).not.toHaveBeenCalled();
  });

  it("posts a panel whose button the bot handles", () => {
    const panel = buildTicketPanelMessage();
    const button = panel.components[0]!.toJSON().components[0] as any;

    expect(button.custom_id).toBe("ticket:create");
    expect(button.label).toBe("Open a ticket");
    expect(panel.embeds[0]!.toJSON().description).toContain("seed phrase");
  });

  it("pings only the requester and the staff roles", () => {
    const welcome = buildTicketWelcomeMessage({
      requesterId: ALICE,
      staffRoleIds: [STAFF_ROLE],
    });

    expect(welcome.content).toBe(`<@${ALICE}> <@&${STAFF_ROLE}>`);
    expect(welcome.allowedMentions).toEqual({ users: [ALICE], roles: [STAFF_ROLE] });
    expect(welcome.embeds[0]!.toJSON().description).toContain("never message you first");
    expect((welcome.components[0]!.toJSON().components[0] as any).custom_id).toBe("ticket:close");
  });

  it("limits the panel command to server managers inside a server", () => {
    const json = TICKET_PANEL_COMMAND.toJSON();

    expect(json.name).toBe("ticketpanel");
    expect(json.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));
    expect(json.description.length).toBeLessThanOrEqual(100);
  });
});

describe("opening a ticket", () => {
  it("creates a private channel for the requester and the support team", async () => {
    const server = createServer();
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });

    expect(await run(interaction)).toBe(true);

    expect(interaction.deferReply).toHaveBeenCalledTimes(1);
    expect(server.created).toHaveLength(1);
    const init = server.created[0];
    expect(init.name).toBe("ticket-alice");
    expect(init.parent).toBe(CATEGORY_ID);
    expect(init.type).toBe(ChannelType.GuildText);
    // Sending overwrites would replace the category's instead of adding to them.
    expect(init).not.toHaveProperty("permissionOverwrites");
    expect(parseTicketTopic(init.topic)).toEqual({ requesterId: ALICE, status: "open" });

    const channel = [...server.channels.values()].find((c) => c.name === "ticket-alice");
    expect(channel.permissionOverwrites.create).toHaveBeenCalledTimes(1);
    const [target, permissions, overwriteOptions] =
      channel.permissionOverwrites.create.mock.calls[0];
    expect(target).toBe(ALICE);
    expect(permissions).toEqual({
      ViewChannel: true,
      SendMessages: true,
      EmbedLinks: true,
      AttachFiles: true,
      ReadMessageHistory: true,
    });
    expect(overwriteOptions.type).toBe(OverwriteType.Member);

    const welcome = channel.send.mock.calls[0][0];
    // The managed bot role and @everyone are not pinged.
    expect(welcome.content).toBe(`<@${ALICE}> <@&${STAFF_ROLE}> <@&${ADMIN_ROLE}>`);
    expect(welcome.allowedMentions.roles).toEqual([STAFF_ROLE, ADMIN_ROLE]);

    expect(lastReply(interaction)).toBe(`Your ticket is open: <#${channel.id}>`);
    expect(server.log.send).toHaveBeenCalledTimes(1);
    const logLine = (server.log.send.mock.calls[0] as any[])[0];
    expect(logLine.content).toBe(
      `Ticket opened: <#${channel.id}> · requester <@${ALICE}> (${ALICE})`,
    );
    expect(logLine.allowedMentions).toEqual({ parse: [] });
  });

  it("allows one open ticket per person", async () => {
    const server = createServer();
    const first = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(first);
    const second = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(second);

    expect(server.created).toHaveLength(1);
    const channel = [...server.channels.values()].find((c) => c.name === "ticket-alice");
    expect(lastReply(second)).toBe(`You already have an open ticket: <#${channel.id}>`);

    // Someone else is not blocked by Alice's ticket.
    const bob = buttonInteraction({
      customId: "ticket:create",
      guild: server.guild,
      userId: BOB,
      username: "bob",
    });
    await run(bob);
    expect(server.created).toHaveLength(2);
  });

  it("does not create two tickets on a double click", async () => {
    const server = createServer();
    const first = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    const second = buttonInteraction({ customId: "ticket:create", guild: server.guild });

    await Promise.all([run(first), run(second)]);

    expect(server.created).toHaveLength(1);
    const replies = [lastReply(first), lastReply(second)];
    expect(replies.filter((reply) => reply.startsWith("Your ticket is open"))).toHaveLength(1);
  });

  it("ignores ticket-like channels outside the ticket category", async () => {
    const server = createServer();
    server.makeTicketChannel({
      name: "ticket-alice",
      topic: buildTicketTopic({ requesterId: ALICE, status: "open" }),
      parent: "some-other-category",
    });
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect(server.created).toHaveLength(1);
  });

  it("refuses when the ticket category is visible to everyone", async () => {
    const server = createServer({ categoryPublic: true });
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect(server.guild.channels.create).not.toHaveBeenCalled();
    expect(lastReply(interaction)).toContain("not set up");
  });

  it("refuses when the bot cannot manage the ticket category", async () => {
    const server = createServer({ botCanManage: false });
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect(server.guild.channels.create).not.toHaveBeenCalled();
    expect(lastReply(interaction)).toContain("not set up");
  });

  it("refuses when the server has no ticket category", async () => {
    const server = createServer({ withCategory: false });
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect(server.guild.channels.create).not.toHaveBeenCalled();
    expect(lastReply(interaction)).toContain("not set up");
  });

  it("honours a configured category id over the name match", async () => {
    vi.stubEnv("SUPPORT_TICKET_CATEGORY_ID", "999");
    const server = createServer();
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect(server.guild.channels.create).not.toHaveBeenCalled();
    expect(lastReply(interaction)).toContain("not set up");
  });

  it("removes the channel instead of letting anyone in when it came out public", async () => {
    const server = createServer({ inherits: false });
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect(server.created).toHaveLength(1);
    const leftovers = [...server.channels.values()].filter((c) => c.name === "ticket-alice");
    expect(leftovers).toHaveLength(0);
    expect(lastReply(interaction)).toContain("couldn't open your ticket");
    expect(server.log.send).not.toHaveBeenCalled();
  });

  it("removes the channel when the requester cannot be added", async () => {
    const server = createServer({ overwriteFails: true });
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect([...server.channels.values()].some((c) => c.name === "ticket-alice")).toBe(false);
    expect(lastReply(interaction)).toContain("couldn't open your ticket");
  });

  it("tells the requester and the log when the channel cannot be created", async () => {
    const server = createServer({ createFails: true });
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect(lastReply(interaction)).toContain("couldn't open your ticket");
    expect((server.log.send.mock.calls[0] as any[])[0].content).toContain(
      "Ticket could not be opened",
    );

    // The lock is released, so the next attempt is not stuck.
    const retry = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(retry);
    expect(lastReply(retry)).toContain("couldn't open your ticket");
  });

  it("works without a ticket log channel", async () => {
    const server = createServer({ withLog: false });
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(interaction);

    expect(lastReply(interaction)).toContain("Your ticket is open");
  });

  it("only works inside a server", async () => {
    const interaction = buttonInteraction({ customId: "ticket:create" });
    await run(interaction);

    expect(lastReply(interaction)).toContain("inside a server");
  });
});

describe("closing a ticket", () => {
  async function openFor(server: ReturnType<typeof createServer>, userId = ALICE, username = "alice") {
    await run(buttonInteraction({ customId: "ticket:create", guild: server.guild, userId, username }));
    return [...server.channels.values()].find((c) => c.name === `ticket-${username}`);
  }

  it("makes the ticket read-only for the requester and logs who closed it", async () => {
    const server = createServer();
    const channel = await openFor(server);
    server.log.send.mockClear();
    const interaction = buttonInteraction({
      customId: "ticket:close",
      guild: server.guild,
      channel,
      userId: BOB,
      username: "bob",
    });

    expect(await run(interaction)).toBe(true);

    expect(interaction.deferUpdate).toHaveBeenCalledTimes(1);
    expect(channel.edit).toHaveBeenCalledTimes(1);
    expect(channel.name).toBe("closed-alice");
    expect(parseTicketTopic(channel.topic)).toEqual({ requesterId: ALICE, status: "closed" });
    const [target, permissions, overwriteOptions] = channel.permissionOverwrites.edit.mock.calls[0];
    expect(target).toBe(ALICE);
    expect(permissions).toEqual({
      ViewChannel: true,
      ReadMessageHistory: true,
      SendMessages: false,
      AddReactions: false,
    });
    expect(overwriteOptions.type).toBe(OverwriteType.Member);
    expect(channel.deleted).toBe(false);

    const disabledButton = interaction.editReply.mock.calls[0][0].components[0].toJSON()
      .components[0];
    expect(disabledButton.disabled).toBe(true);
    const notice = channel.send.mock.calls.at(-1)[0];
    expect(notice.content).toContain(`Ticket closed by <@${BOB}>`);
    expect(notice.content).toContain("read-only");
    expect(notice.allowedMentions).toEqual({ parse: [] });
    expect((server.log.send.mock.calls[0] as any[])[0].content).toBe(
      `Ticket closed: <#${channel.id}> · requester <@${ALICE}> (${ALICE}) · closed by <@${BOB}> (${BOB})`,
    );
  });

  it("lets the requester open a new ticket afterwards", async () => {
    const server = createServer();
    const channel = await openFor(server);
    await run(buttonInteraction({ customId: "ticket:close", guild: server.guild, channel }));
    const again = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    await run(again);

    expect(server.created).toHaveLength(2);
    expect(lastReply(again)).toContain("Your ticket is open");
  });

  it("does nothing to a ticket that is already closed", async () => {
    const server = createServer();
    const channel = await openFor(server);
    await run(buttonInteraction({ customId: "ticket:close", guild: server.guild, channel }));
    const second = buttonInteraction({ customId: "ticket:close", guild: server.guild, channel });
    await run(second);

    expect(channel.edit).toHaveBeenCalledTimes(1);
    expect(second.reply.mock.calls[0][0].content).toContain("already closed");
  });

  it("refuses outside a ticket channel", async () => {
    const server = createServer();
    const interaction = buttonInteraction({
      customId: "ticket:close",
      guild: server.guild,
      channel: server.log,
    });
    await run(interaction);

    expect(interaction.reply.mock.calls[0][0].content).toContain("not a support ticket");
    expect(interaction.deferUpdate).not.toHaveBeenCalled();
  });

  it("leaves the ticket open when Discord rejects the change", async () => {
    const server = createServer();
    const channel = await openFor(server);
    channel.edit.mockRejectedValueOnce(new Error("Missing Permissions"));
    server.log.send.mockClear();
    const interaction = buttonInteraction({ customId: "ticket:close", guild: server.guild, channel });
    await run(interaction);

    expect(parseTicketTopic(channel.topic)?.status).toBe("open");
    expect(channel.permissionOverwrites.edit).not.toHaveBeenCalled();
    expect(interaction.followUp.mock.calls[0][0].content).toContain("couldn't close");
    expect(server.log.send).not.toHaveBeenCalled();
  });

  it("still closes when the requester cannot be made read-only", async () => {
    const server = createServer();
    const channel = await openFor(server);
    channel.permissionOverwrites.edit.mockRejectedValueOnce(new Error("Unknown Member"));
    const interaction = buttonInteraction({ customId: "ticket:close", guild: server.guild, channel });
    await run(interaction);

    expect(parseTicketTopic(channel.topic)?.status).toBe("closed");
    const notice = channel.send.mock.calls.at(-1)[0];
    expect(notice.content).toContain("Ticket closed by");
    expect(notice.content).not.toContain("read-only");
  });

  it("never throws into the gateway listener", async () => {
    const server = createServer();
    const interaction = buttonInteraction({ customId: "ticket:create", guild: server.guild });
    interaction.deferReply.mockRejectedValueOnce(new Error("Unknown interaction"));

    await expect(run(interaction)).resolves.toBe(true);
    expect(server.guild.channels.create).not.toHaveBeenCalled();
  });
});

describe("/ticketpanel", () => {
  function commandInteraction(input: { guild?: any; canManage?: boolean; channel?: any }) {
    return {
      guild: input.guild ?? null,
      guildId: input.guild?.id ?? null,
      channel: input.channel ?? null,
      inCachedGuild: () => Boolean(input.guild),
      memberPermissions: { has: () => input.canManage ?? true },
      reply: vi.fn(async (..._args: any[]) => undefined),
      deferReply: vi.fn(async (..._args: any[]) => undefined),
      editReply: vi.fn(async (..._args: any[]) => undefined),
    };
  }
  const runCommand = (interaction: unknown) =>
    handleTicketPanelCommand(interaction as ChatInputCommandInteraction);
  const textChannel = () => ({
    id: "800000000000000001",
    type: ChannelType.GuildText,
    send: vi.fn(async (..._args: any[]) => undefined),
  });

  it("posts the panel for a server manager", async () => {
    const server = createServer();
    const channel = textChannel();
    const interaction = commandInteraction({ guild: server.guild, channel });
    await runCommand(interaction);

    expect(channel.send).toHaveBeenCalledTimes(1);
    const panel = (channel.send.mock.calls[0] as any[])[0];
    expect(panel.components[0].toJSON().components[0].custom_id).toBe("ticket:create");
    expect(interaction.editReply).toHaveBeenCalledWith(
      "Ticket panel posted. Members can also use `/ticket`.",
    );
    // Posting a panel is also when a newly set-up server gets /ticket.
    expect(server.guild.commands.create).toHaveBeenCalledTimes(1);
    expect((server.guild.commands.create.mock.calls[0] as any[])[0].name).toBe("ticket");
  });

  it("still posts the panel when /ticket cannot be registered", async () => {
    const server = createServer({ commandRegistrationFails: true });
    const channel = textChannel();
    const interaction = commandInteraction({ guild: server.guild, channel });
    await runCommand(interaction);

    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith("Ticket panel posted.");
  });

  it("refuses members who cannot manage the server", async () => {
    const server = createServer();
    const channel = textChannel();
    const interaction = commandInteraction({ guild: server.guild, channel, canManage: false });
    await runCommand(interaction);

    expect(channel.send).not.toHaveBeenCalled();
    expect((interaction.reply.mock.calls[0] as any[])[0].content).toContain("manage this server");
  });

  it("explains the setup when there is no ticket category", async () => {
    const server = createServer({ withCategory: false });
    const channel = textChannel();
    const interaction = commandInteraction({ guild: server.guild, channel });
    await runCommand(interaction);

    expect(channel.send).not.toHaveBeenCalled();
    expect((interaction.editReply.mock.calls[0] as any[])[0]).toContain("private category");
  });
});

describe("/ticket", () => {
  function ticketCommandInteraction(input: { guild?: any; userId?: string; username?: string }) {
    return {
      commandName: "ticket",
      user: { id: input.userId ?? ALICE, username: input.username ?? "alice" },
      guild: input.guild ?? null,
      guildId: input.guild?.id ?? null,
      inCachedGuild: () => Boolean(input.guild),
      deferReply: vi.fn(async (..._args: any[]) => undefined),
      editReply: vi.fn(async (..._args: any[]) => undefined),
    };
  }
  const runTicket = (interaction: unknown) =>
    handleTicketCommand(interaction as ChatInputCommandInteraction);

  it("is a server-only command anyone can use", () => {
    const json = TICKET_COMMAND.toJSON();

    expect(json.name).toBe("ticket");
    expect(json.default_member_permissions).toBeUndefined();
    expect(json.contexts).toEqual([0]);
    expect(json.description.length).toBeLessThanOrEqual(100);
  });

  it("opens the same private ticket as the panel button", async () => {
    const server = createServer();
    const interaction = ticketCommandInteraction({ guild: server.guild });
    await runTicket(interaction);

    expect(interaction.deferReply.mock.calls[0]![0]).toEqual({ flags: 64 });
    expect(server.created).toHaveLength(1);
    expect(server.created[0].name).toBe("ticket-alice");
    expect(server.created[0].parent).toBe(CATEGORY_ID);
    const channel = [...server.channels.values()].find((c) => c.name === "ticket-alice");
    expect(channel.permissionOverwrites.create.mock.calls[0][0]).toBe(ALICE);
    expect(lastReply(interaction)).toBe(`Your ticket is open: <#${channel.id}>`);
    expect((server.log.send.mock.calls[0] as any[])[0].content).toContain("Ticket opened");
  });

  it("shares the one-ticket limit with the button", async () => {
    const server = createServer();
    await run(buttonInteraction({ customId: "ticket:create", guild: server.guild }));
    const interaction = ticketCommandInteraction({ guild: server.guild });
    await runTicket(interaction);

    expect(server.created).toHaveLength(1);
    expect(lastReply(interaction)).toContain("You already have an open ticket");
  });

  it("explains itself in a server without tickets", async () => {
    const server = createServer({ withCategory: false });
    const interaction = ticketCommandInteraction({ guild: server.guild });
    await runTicket(interaction);

    expect(server.guild.channels.create).not.toHaveBeenCalled();
    expect(lastReply(interaction)).toContain("not set up");
  });

  it("never throws into the gateway listener", async () => {
    const server = createServer();
    const interaction = ticketCommandInteraction({ guild: server.guild });
    interaction.deferReply.mockRejectedValueOnce(new Error("Unknown interaction"));

    await expect(runTicket(interaction)).resolves.toBeUndefined();
  });

  it("is registered only in servers that have a ticket category", async () => {
    const withTickets = createServer();
    const without = createServer({ withCategory: false });
    without.guild.id = "100000000000000002";

    const registered = await syncTicketCommands([
      withTickets.guild,
      without.guild,
    ] as any);

    expect(registered).toEqual([GUILD_ID]);
    expect(withTickets.guild.commands.create).toHaveBeenCalledTimes(1);
    expect((withTickets.guild.commands.create.mock.calls[0] as any[])[0].name).toBe("ticket");
    expect(without.guild.commands.create).not.toHaveBeenCalled();
  });

  it("keeps going when one server refuses the registration", async () => {
    const broken = createServer({ commandRegistrationFails: true });
    broken.guild.id = "100000000000000003";
    const fine = createServer();

    const registered = await syncTicketCommands([broken.guild, fine.guild] as any);

    expect(registered).toEqual([GUILD_ID]);
  });
});
