import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  adminManualActionsTable,
  callerGroupProfilesTable,
  callerPayoutsTable,
  callerRewardPayoutsTable,
  callersTable,
  callsTable,
  callThesesTable,
  certificationAuditLogTable,
  tokenScansTable,
  treasuryPaymentNotificationsTable,
  vaultPositionsTable,
} from "@workspace/db/schema";

/**
 * One person can use both Discord and Telegram. Each platform stores its own
 * caller row (`123…` vs `telegram:123`), but when both rows carry the same
 * payout wallet they are the same account: the older row wins and the newer
 * row is folded into it.
 */
function normalizeWallet(wallet: string | null | undefined): string | null {
  const trimmed = wallet?.trim();
  return trimmed ? trimmed : null;
}

/** The oldest caller row already carrying this payout wallet. */
export async function findCallerByWallet(
  wallet: string | null | undefined,
  excludeCallerId?: number,
): Promise<typeof callersTable.$inferSelect | null> {
  const normalized = normalizeWallet(wallet);
  if (!normalized) return null;
  const [row] = await db
    .select()
    .from(callersTable)
    .where(
      excludeCallerId
        ? and(
            eq(callersTable.payoutWallet, normalized),
            ne(callersTable.id, excludeCallerId),
          )
        : eq(callersTable.payoutWallet, normalized),
    )
    .orderBy(callersTable.id)
    .limit(1);
  return row ?? null;
}

/**
 * Fold `duplicateCallerId` into `canonicalCallerId`: move every call, profile,
 * thesis, payout and audit row onto the surviving caller and delete the
 * duplicate. Returns the surviving caller.
 */
export async function mergeCallers(
  canonicalCallerId: number,
  duplicateCallerId: number,
  reason = "Same payout wallet on another platform",
): Promise<typeof callersTable.$inferSelect> {
  if (canonicalCallerId === duplicateCallerId) {
    const [only] = await db
      .select()
      .from(callersTable)
      .where(eq(callersTable.id, canonicalCallerId))
      .limit(1);
    if (!only) throw new Error("Caller not found for merge");
    return only;
  }
  const [canonical] = await db
    .select()
    .from(callersTable)
    .where(eq(callersTable.id, canonicalCallerId))
    .limit(1);
  const [duplicate] = await db
    .select()
    .from(callersTable)
    .where(eq(callersTable.id, duplicateCallerId))
    .limit(1);
  if (!canonical || !duplicate) throw new Error("Caller not found for merge");

  // Group profiles are unique per (caller, guild): keep the canonical one and
  // carry over a wallet/status the canonical may be missing.
  const duplicateProfiles = await db
    .select()
    .from(callerGroupProfilesTable)
    .where(eq(callerGroupProfilesTable.callerId, duplicateCallerId));
  for (const profile of duplicateProfiles) {
    const [existing] = await db
      .select()
      .from(callerGroupProfilesTable)
      .where(
        and(
          eq(callerGroupProfilesTable.callerId, canonicalCallerId),
          eq(callerGroupProfilesTable.guildId, profile.guildId),
        ),
      )
      .limit(1);
    if (existing) {
      await db
        .update(callerGroupProfilesTable)
        .set({
          payoutWallet: existing.payoutWallet ?? profile.payoutWallet,
          updatedAt: new Date(),
        })
        .where(eq(callerGroupProfilesTable.id, existing.id));
      await db
        .delete(callerGroupProfilesTable)
        .where(eq(callerGroupProfilesTable.id, profile.id));
    } else {
      await db
        .update(callerGroupProfilesTable)
        .set({ callerId: canonicalCallerId, updatedAt: new Date() })
        .where(eq(callerGroupProfilesTable.id, profile.id));
    }
  }

  await db
    .update(callsTable)
    .set({ callerId: canonicalCallerId })
    .where(eq(callsTable.callerId, duplicateCallerId));

  await db
    .update(vaultPositionsTable)
    .set({ callerId: canonicalCallerId })
    .where(eq(vaultPositionsTable.callerId, duplicateCallerId));

  await db
    .update(callerPayoutsTable)
    .set({ callerId: canonicalCallerId })
    .where(eq(callerPayoutsTable.callerId, duplicateCallerId));

  // Rewards follow the surviving account so its saved wallet is the one paid.
  await db
    .update(callerRewardPayoutsTable)
    .set({ callerId: canonicalCallerId })
    .where(eq(callerRewardPayoutsTable.callerId, duplicateCallerId));

  await db
    .update(certificationAuditLogTable)
    .set({ callerId: canonicalCallerId })
    .where(eq(certificationAuditLogTable.callerId, duplicateCallerId));

  await db
    .update(adminManualActionsTable)
    .set({ callerId: canonicalCallerId })
    .where(eq(adminManualActionsTable.callerId, duplicateCallerId));

  // Treasury notifications are unique per (tx, caller): move the ones that do
  // not collide, drop the rest.
  await db.execute(sql`
    delete from treasury_payment_notifications d
    where d.caller_id = ${duplicateCallerId}
      and exists (
        select 1 from treasury_payment_notifications c
        where c.caller_id = ${canonicalCallerId}
          and c.transaction_signature = d.transaction_signature
      )
  `);
  await db
    .update(treasuryPaymentNotificationsTable)
    .set({ callerId: canonicalCallerId })
    .where(eq(treasuryPaymentNotificationsTable.callerId, duplicateCallerId));

  // Free-text platform ids (no FK): the duplicate platform's rows now point at
  // the surviving caller's id.
  await db
    .update(callThesesTable)
    .set({ submitterDiscordId: canonical.discordUserId })
    .where(eq(callThesesTable.submitterDiscordId, duplicate.discordUserId));
  await db
    .update(tokenScansTable)
    .set({ scannedByDiscordId: canonical.discordUserId })
    .where(eq(tokenScansTable.scannedByDiscordId, duplicate.discordUserId));

  await db
    .update(callersTable)
    .set({
      payoutWallet: canonical.payoutWallet ?? duplicate.payoutWallet,
      updatedAt: new Date(),
    })
    .where(eq(callersTable.id, canonicalCallerId));

  await db
    .insert(certificationAuditLogTable)
    .values({
      callerId: canonicalCallerId,
      guildId: canonical.guildId,
      previousStatus: canonical.certificationStatus,
      newStatus: canonical.certificationStatus,
      actor: "system:account-merge",
      reason: `${reason}: merged ${duplicate.discordUserId} into ${canonical.discordUserId}`,
    })
    .catch(() => undefined);

  // Keep the duplicate's platform row so its next command still resolves, but
  // mark it as an alias of the surviving account.
  await db
    .update(callersTable)
    .set({ accountId: canonicalCallerId, updatedAt: new Date() })
    .where(eq(callersTable.id, duplicateCallerId));

  const [survivor] = await db
    .select()
    .from(callersTable)
    .where(eq(callersTable.id, canonicalCallerId))
    .limit(1);
  return survivor!;
}

/**
 * Called after a payout wallet is saved: if another caller already uses that
 * wallet, the two platform identities become one account.
 */
export async function mergeByWallet(
  callerId: number,
  wallet: string,
): Promise<{ callerId: number; merged: boolean }> {
  const normalized = normalizeWallet(wallet);
  if (!normalized) return { callerId, merged: false };
  const other = await findCallerByWallet(normalized, callerId);
  if (!other) return { callerId, merged: false };
  // Oldest row survives so history stays on a stable caller id.
  const [canonical, duplicate] =
    other.id < callerId ? [other, { id: callerId }] : [{ id: callerId }, other];
  await mergeCallers(canonical.id, duplicate.id);
  return { callerId: canonical.id, merged: true };
}
