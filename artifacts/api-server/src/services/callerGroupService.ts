import { and, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callersTable,
  type Caller,
  type CallerGroupProfile,
} from "@workspace/db/schema";

export type GroupCaller = {
  id: number;
  callerId: number;
  discordUserId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  guildId: string;
  payoutWallet: string | null;
  certificationStatus: string;
  certifiedAt: Date | null;
  certifiedBy: string | null;
  certificationNotes: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function combineCallerAndProfile(
  caller: Caller,
  profile: CallerGroupProfile,
): GroupCaller {
  return {
    id: profile.id,
    callerId: caller.id,
    discordUserId: caller.discordUserId,
    username: caller.username,
    displayName: caller.displayName,
    avatarUrl: caller.avatarUrl,
    guildId: profile.guildId,
    payoutWallet: profile.payoutWallet,
    certificationStatus: profile.certificationStatus,
    certifiedAt: profile.certifiedAt,
    certifiedBy: profile.certifiedBy,
    certificationNotes: profile.certificationNotes,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

export async function getOrCreateCallerGroupProfile(
  caller: Caller,
  guildId: string,
): Promise<GroupCaller> {
  const [existing] = await db
    .select()
    .from(callerGroupProfilesTable)
    .where(
      and(
        eq(callerGroupProfilesTable.callerId, caller.id),
        eq(callerGroupProfilesTable.guildId, guildId),
      ),
    )
    .limit(1);
  if (existing) return combineCallerAndProfile(caller, existing);

  const isLegacyHomeGroup = caller.guildId === guildId;
  await db
    .insert(callerGroupProfilesTable)
    .values({
      callerId: caller.id,
      guildId,
      payoutWallet: isLegacyHomeGroup ? caller.payoutWallet : null,
      certificationStatus: isLegacyHomeGroup
        ? caller.certificationStatus
        : "unqualified",
      certifiedAt: isLegacyHomeGroup ? caller.certifiedAt : null,
      certifiedBy: isLegacyHomeGroup ? caller.certifiedBy : null,
      certificationNotes: isLegacyHomeGroup
        ? caller.certificationNotes
        : null,
    })
    .onConflictDoNothing({
      target: [
        callerGroupProfilesTable.callerId,
        callerGroupProfilesTable.guildId,
      ],
    });

  const [createdOrExisting] = await db
    .select()
    .from(callerGroupProfilesTable)
    .where(
      and(
        eq(callerGroupProfilesTable.callerId, caller.id),
        eq(callerGroupProfilesTable.guildId, guildId),
      ),
    )
    .limit(1);
  if (!createdOrExisting) {
    throw new Error(
      `Could not create caller profile for user ${caller.id} in group ${guildId}`,
    );
  }
  return combineCallerAndProfile(caller, createdOrExisting);
}

export async function getGroupCallerByProfileId(
  profileId: number,
): Promise<GroupCaller | null> {
  const [row] = await db
    .select({ caller: callersTable, profile: callerGroupProfilesTable })
    .from(callerGroupProfilesTable)
    .innerJoin(
      callersTable,
      eq(callerGroupProfilesTable.callerId, callersTable.id),
    )
    .where(eq(callerGroupProfilesTable.id, profileId))
    .limit(1);
  return row ? combineCallerAndProfile(row.caller, row.profile) : null;
}
