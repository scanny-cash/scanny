import { db } from "@workspace/db";
import { callThesesTable, callsTable } from "@workspace/db/schema";
import { and, desc, eq } from "drizzle-orm";

export async function getCallThesisForUser(
  callId: number,
  discordUserId: string,
) {
  const [thesis] = await db
    .select()
    .from(callThesesTable)
    .where(
      and(
        eq(callThesesTable.callId, callId),
        eq(callThesesTable.submitterDiscordId, discordUserId),
      ),
    )
    .limit(1);
  return thesis ?? null;
}

export async function upsertCallThesis(input: {
  callId: number;
  guildId: string;
  discordUserId: string;
  username: string;
  displayName: string;
  thesis: string;
}) {
  const [call] = await db
    .select()
    .from(callsTable)
    .where(
      and(
        eq(callsTable.id, input.callId),
        eq(callsTable.guildId, input.guildId),
      ),
    )
    .limit(1);
  if (!call) return null;

  const previous = await getCallThesisForUser(input.callId, input.discordUserId);
  const [submission] = await db
    .insert(callThesesTable)
    .values({
      callId: input.callId,
      guildId: input.guildId,
      submitterDiscordId: input.discordUserId,
      submitterUsername: input.username,
      submitterDisplayName: input.displayName,
      thesis: input.thesis,
    })
    .onConflictDoUpdate({
      target: [
        callThesesTable.callId,
        callThesesTable.submitterDiscordId,
      ],
      set: {
        guildId: input.guildId,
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

export async function listCallThesesForGuild(
  guildId: string,
  mint?: string,
) {
  const filters = mint
    ? and(
        eq(callThesesTable.guildId, guildId),
        eq(callsTable.mint, mint),
      )
    : eq(callThesesTable.guildId, guildId);
  return db
    .select({
      callId: callThesesTable.callId,
      symbol: callsTable.symbol,
      name: callsTable.name,
      mint: callsTable.mint,
      submitterUsername: callThesesTable.submitterUsername,
      submitterDisplayName: callThesesTable.submitterDisplayName,
      thesis: callThesesTable.thesis,
      updatedAt: callThesesTable.updatedAt,
    })
    .from(callThesesTable)
    .innerJoin(callsTable, eq(callThesesTable.callId, callsTable.id))
    .where(filters)
    .orderBy(desc(callThesesTable.updatedAt))
    .limit(5);
}
