import { db } from "@workspace/db";
import { callThesesTable, callsTable } from "@workspace/db/schema";
import { and, desc, eq } from "drizzle-orm";

export async function getCallThesisForUser(
  parentMessageId: string,
  discordUserId: string,
) {
  const [thesis] = await db
    .select()
    .from(callThesesTable)
    .where(
      and(
        eq(callThesesTable.parentMessageId, parentMessageId),
        eq(callThesesTable.submitterDiscordId, discordUserId),
      ),
    )
    .limit(1);
  return thesis ?? null;
}

export async function upsertCallThesis(input: {
  callId: number | null;
  guildId: string;
  channelId: string;
  parentMessageId: string;
  mint: string;
  symbol: string;
  name: string;
  discordUserId: string;
  username: string;
  displayName: string;
  thesis: string;
}) {
  let call: typeof callsTable.$inferSelect | null = null;
  if (input.callId !== null) {
    const [matchedCall] = await db
      .select()
      .from(callsTable)
      .where(
        and(
          eq(callsTable.id, input.callId),
          eq(callsTable.guildId, input.guildId),
        ),
      )
      .limit(1);
    if (!matchedCall || matchedCall.messageId !== input.parentMessageId) {
      return null;
    }
    call = matchedCall;
  }

  const previous = await getCallThesisForUser(
    input.parentMessageId,
    input.discordUserId,
  );
  const [submission] = await db
    .insert(callThesesTable)
    .values({
      callId: input.callId,
      guildId: input.guildId,
      channelId: input.channelId,
      parentMessageId: input.parentMessageId,
      mint: input.mint,
      symbol: input.symbol,
      name: input.name,
      submitterDiscordId: input.discordUserId,
      submitterUsername: input.username,
      submitterDisplayName: input.displayName,
      thesis: input.thesis,
    })
    .onConflictDoUpdate({
      target: [
        callThesesTable.guildId,
        callThesesTable.parentMessageId,
        callThesesTable.submitterDiscordId,
      ],
      set: {
        callId: input.callId,
        guildId: input.guildId,
        channelId: input.channelId,
        mint: input.mint,
        symbol: input.symbol,
        name: input.name,
        submitterUsername: input.username,
        submitterDisplayName: input.displayName,
        thesis: input.thesis,
        updatedAt: new Date(),
      },
    })
    .returning();

  if (!submission) throw new Error("Thesis could not be saved.");
  return { call, previous, submission };
}

export async function updateCallThesisPublicMessage(
  thesisId: number,
  publicMessageId: string,
): Promise<void> {
  await db
    .update(callThesesTable)
    .set({ publicMessageId, updatedAt: new Date() })
    .where(eq(callThesesTable.id, thesisId));
}

export async function listLatestCallThesesForCoin(
  guildId: string,
  mint: string,
) {
  const submissions = await db
    .select({
      submitterDiscordId: callThesesTable.submitterDiscordId,
      submitterUsername: callThesesTable.submitterUsername,
      submitterDisplayName: callThesesTable.submitterDisplayName,
      thesis: callThesesTable.thesis,
      updatedAt: callThesesTable.updatedAt,
    })
    .from(callThesesTable)
    .where(
      and(
        eq(callThesesTable.guildId, guildId),
        eq(callThesesTable.mint, mint),
      ),
    )
    .orderBy(desc(callThesesTable.updatedAt))
    .limit(50);

  const latestBySubmitter = new Map<
    string,
    (typeof submissions)[number]
  >();
  for (const submission of submissions) {
    if (!latestBySubmitter.has(submission.submitterDiscordId)) {
      latestBySubmitter.set(submission.submitterDiscordId, submission);
    }
  }
  return Array.from(latestBySubmitter.values()).slice(0, 5);
}

export async function listCallThesesForGuild(
  guildId: string,
  mint?: string,
) {
  const filters = mint
    ? and(
        eq(callThesesTable.guildId, guildId),
        eq(callThesesTable.mint, mint),
      )
    : eq(callThesesTable.guildId, guildId);
  return db
    .select({
      callId: callThesesTable.callId,
      symbol: callThesesTable.symbol,
      name: callThesesTable.name,
      mint: callThesesTable.mint,
      submitterUsername: callThesesTable.submitterUsername,
      submitterDisplayName: callThesesTable.submitterDisplayName,
      thesis: callThesesTable.thesis,
      updatedAt: callThesesTable.updatedAt,
    })
    .from(callThesesTable)
    .where(filters)
    .orderBy(desc(callThesesTable.updatedAt))
    .limit(5);
}
