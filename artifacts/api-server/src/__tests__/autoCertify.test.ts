import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callersTable,
  callsTable,
  certificationAuditLogTable,
} from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { getOrCreateCallerGroupProfile } from "../services/callerGroupService";

const notifyMock = vi.hoisted(() =>
  vi.fn(async () => ({
    status: "skipped" as const,
    platform: "unknown" as const,
    message: "mocked",
  })),
);

vi.mock("../services/certificationNotifications", () => ({
  notifyCallerMonetized: notifyMock,
}));

import { syncCallerEligibility } from "../services/certificationEngine";

function qualifyingCalls(callerId: number, guildId: string) {
  return Array.from({ length: 10 }, (_, index) => ({
    callerId,
    guildId,
    mint: `AutoCertMint${index}11111111111111111111111111`,
    symbol: `AC${index}`,
    name: `Auto Cert Coin ${index}`,
    channelId: "channel-1",
    entryPriceUsd: 1,
    entryMarketCapUsd: 10_000,
    currentPriceUsd: index < 6 ? 1.2 : 0.8,
    currentMarketCapUsd: index < 6 ? 12_000 : 8_000,
    athPriceUsd: index < 6 ? 1.5 : 1.49,
    athMarketCapUsd: index < 6 ? 15_000 : 14_900,
    currentMultiplier: index < 6 ? 1.2 : 0.8,
    athMultiplier: index < 6 ? 1.5 : 1.49,
    netReturnPct: index < 6 ? 20 : -20,
    isFirstCall: true,
    triggeredVaultBuy: false,
  }));
}

describe("syncCallerEligibility auto-certify", () => {
  let callerId = 0;
  let profileId = 0;
  const guildId = "auto-cert-guild";

  beforeEach(async () => {
    notifyMock.mockClear();
    const unique = `auto_cert_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const [caller] = await db
      .insert(callersTable)
      .values({
        discordUserId: unique,
        username: unique,
        displayName: "Auto Cert Test",
      })
      .returning();
    callerId = caller!.id;
    const profile = await getOrCreateCallerGroupProfile(caller!, guildId);
    profileId = profile.id;
    await db.insert(callsTable).values(qualifyingCalls(callerId, guildId));
  });

  afterEach(async () => {
    await db
      .delete(certificationAuditLogTable)
      .where(eq(certificationAuditLogTable.callerId, callerId));
    await db.delete(callsTable).where(eq(callsTable.callerId, callerId));
    await db
      .delete(callerGroupProfilesTable)
      .where(eq(callerGroupProfilesTable.callerId, callerId));
    await db.delete(callersTable).where(eq(callersTable.id, callerId));
  });

  it("promotes unqualified callers that meet the gate to certified and notifies", async () => {
    const result = await syncCallerEligibility(profileId);

    expect(result.caller.certificationStatus).toBe("certified");
    expect(result.caller.certifiedBy).toBe("system:auto-certify");
    expect(result.evaluation.meetsAllAutomatedCriteria).toBe(true);
    expect(result.autoCertified).toBe(true);

    const [persisted] = await db
      .select()
      .from(callerGroupProfilesTable)
      .where(eq(callerGroupProfilesTable.id, profileId));
    expect(persisted?.certificationStatus).toBe("certified");
    expect(persisted?.certifiedBy).toBe("system:auto-certify");

    const audits = await db
      .select()
      .from(certificationAuditLogTable)
      .where(eq(certificationAuditLogTable.callerId, callerId));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor: "system:auto-certify",
      previousStatus: "unqualified",
      newStatus: "certified",
    });

    expect(notifyMock).toHaveBeenCalledOnce();
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: profileId,
        certificationStatus: "certified",
        certifiedBy: "system:auto-certify",
      }),
      { trigger: "auto_certify", evaluation: expect.objectContaining({
        totalCallsCount: 10, positiveCallsCount: 6, hitRatePct: 60, unverifiedCallsCount: 0,
      }) },
    );
  });

  it("promotes eligible callers that still meet the gate to certified", async () => {
    await db
      .update(callerGroupProfilesTable)
      .set({ certificationStatus: "eligible", updatedAt: new Date() })
      .where(eq(callerGroupProfilesTable.id, profileId));

    const result = await syncCallerEligibility(profileId);

    expect(result.autoCertified).toBe(true);
    expect(result.caller.certificationStatus).toBe("certified");
    const [audit] = await db
      .select()
      .from(certificationAuditLogTable)
      .where(eq(certificationAuditLogTable.callerId, callerId));
    expect(audit?.previousStatus).toBe("eligible");
    expect(audit?.actor).toBe("system:auto-certify");
    expect(notifyMock).toHaveBeenCalledOnce();
  });

  it("never auto-certifies revoked callers even when they meet the gate", async () => {
    await db
      .update(callerGroupProfilesTable)
      .set({
        certificationStatus: "revoked",
        certificationNotes: "revoked for test",
        updatedAt: new Date(),
      })
      .where(eq(callerGroupProfilesTable.id, profileId));

    const result = await syncCallerEligibility(profileId);

    expect(result.autoCertified).toBe(false);
    expect(result.caller.certificationStatus).toBe("revoked");
    expect(result.evaluation.meetsAllAutomatedCriteria).toBe(true);

    const audits = await db
      .select()
      .from(certificationAuditLogTable)
      .where(eq(certificationAuditLogTable.callerId, callerId));
    expect(audits).toHaveLength(0);
    expect(notifyMock).not.toHaveBeenCalled();
  });
});
