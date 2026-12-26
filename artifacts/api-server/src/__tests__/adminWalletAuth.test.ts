import {
  generateKeyPairSync,
  sign as signEd25519,
} from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@workspace/db";
import {
  adminManualActionsTable,
  callerGroupProfilesTable,
  callsTable,
  callersTable,
  certificationAuditLogTable,
  treasuryPaymentNotificationsTable,
} from "@workspace/db/schema";
import { getOrCreateCallerGroupProfile } from "../services/callerGroupService";
import { eq, sql } from "drizzle-orm";
import {
  createAdminChallenge,
  createAdminSessionToken,
  getAdminSessionFromToken,
  getTrustedAdminOrigin,
  getAdminWalletFromToken,
  isAdminWalletAllowed,
  requireAdminWallet,
  verifyAdminWalletSignature,
} from "../services/adminWalletAuth";
import { approveCallerCertification } from "../services/certificationEngine";
import * as marketChart from "../services/marketChart";
import app from "../app";

const previousSecret = process.env["SESSION_SECRET"];
const previousAllowlist = process.env["ADMIN_WALLET_ALLOWLIST"];
const previousVaultOnly = process.env["ADMIN_VAULT_ONLY"];
const previousVaultWallet = process.env["VAULT_WALLET_ADDRESS"];
const previousAllowedOrigins = process.env["ADMIN_ALLOWED_ORIGINS"];
const SESSION_SECRET = "admin-wallet-auth-test-secret-which-is-long-enough";

afterEach(() => {
  if (previousSecret === undefined) delete process.env["SESSION_SECRET"];
  else process.env["SESSION_SECRET"] = previousSecret;
  if (previousAllowlist === undefined) delete process.env["ADMIN_WALLET_ALLOWLIST"];
  else process.env["ADMIN_WALLET_ALLOWLIST"] = previousAllowlist;
  if (previousVaultOnly === undefined) delete process.env["ADMIN_VAULT_ONLY"];
  else process.env["ADMIN_VAULT_ONLY"] = previousVaultOnly;
  if (previousVaultWallet === undefined) delete process.env["VAULT_WALLET_ADDRESS"];
  else process.env["VAULT_WALLET_ADDRESS"] = previousVaultWallet;
  if (previousAllowedOrigins === undefined) delete process.env["ADMIN_ALLOWED_ORIGINS"];
  else process.env["ADMIN_ALLOWED_ORIGINS"] = previousAllowedOrigins;
});

function encodeBase58(bytes: Buffer): string {
  const alphabet =
    "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let integer = BigInt(`0x${bytes.toString("hex") || "0"}`);
  let encoded = "";
  while (integer > 0n) {
    const remainder = Number(integer % 58n);
    encoded = `${alphabet[remainder]}${encoded}`;
    integer /= 58n;
  }
  const leadingZeroes = bytes.toString("hex").match(/^(00)+/)?.[0].length;
  const leadingOnes = leadingZeroes ? leadingZeroes / 2 : 0;
  return `${"1".repeat(leadingOnes)}${encoded}`;
}

function makeWallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const address = encodeBase58(Buffer.from(spki).subarray(-32));
  return { address, privateKey };
}

function mockRequest(cookie?: string): Request {
  return {
    headers: {
      ...(cookie ? { cookie: `scanny_admin_session=${cookie}` } : {}),
    },
  } as Request;
}

function mockResponse() {
  const response = {
    locals: {} as Record<string, unknown>,
    setHeader: vi.fn(function setHeader() {
      return response;
    }),
    status: vi.fn(function status() {
      return response;
    }),
    json: vi.fn(),
  };
  return response as unknown as Response & typeof response;
}

describe("Solana admin wallet authentication", () => {
  it("does not trust a spoofed forwarded host for admin origin checks", () => {
    process.env["ADMIN_ALLOWED_ORIGINS"] = "https://scannybot.fun,https://scanny.cash";
    const request = { get: (name: string) => ({ origin: "https://evil.example",
      host: "scannybot.fun", "x-forwarded-host": "evil.example" })[name.toLowerCase()] } as Request;
    expect(getTrustedAdminOrigin(request)).toBeNull();
    const wrongHost = { get: (name: string) => ({ origin: "https://scannybot.fun",
      host: "evil.example", "x-forwarded-host": "scannybot.fun" })[name.toLowerCase()] } as Request;
    expect(getTrustedAdminOrigin(wrongHost)).toBeNull();
    const valid = { get: (name: string) => ({ origin: "https://scannybot.fun",
      host: "scannybot.fun" })[name.toLowerCase()] } as Request;
    expect(getTrustedAdminOrigin(valid)).toBe("https://scannybot.fun");
  });
  it("invalidates non-vault and Discord sessions when vault-only mode is enabled", () => {
    const vault = makeWallet();
    const other = makeWallet();
    process.env["SESSION_SECRET"] = SESSION_SECRET;
    process.env["ADMIN_WALLET_ALLOWLIST"] = other.address;
    const oldWalletSession = createAdminSessionToken(other.address)!;
    const oldDiscordSession = createAdminSessionToken({ discordUserId: "123", role: "team" })!;
    process.env["VAULT_WALLET_ADDRESS"] = vault.address;
    process.env["ADMIN_VAULT_ONLY"] = "true";
    expect(isAdminWalletAllowed(vault.address)).toBe(true);
    expect(isAdminWalletAllowed(other.address)).toBe(false);
    expect(getAdminSessionFromToken(oldWalletSession)).toBeNull();
    expect(getAdminSessionFromToken(oldDiscordSession)).toBeNull();
    expect(createAdminSessionToken(other.address)).toBeNull();
    expect(createAdminSessionToken({ discordUserId: "123", role: "team" })).toBeNull();
    expect(getAdminSessionFromToken(createAdminSessionToken(vault.address)!)).toMatchObject({
      walletAddress: vault.address, role: "team",
    });
    const issued = createAdminSessionToken(vault.address, 1_800_000_000_000)!;
    expect(getAdminSessionFromToken(issued, 1_800_000_000_000 + 60 * 60 * 1000)).toBeNull();
  });
  it("accepts an allowlisted wallet signature and rejects altered messages", () => {
    const { address, privateKey } = makeWallet();
    process.env["ADMIN_WALLET_ALLOWLIST"] = address;
    const challenge = createAdminChallenge(
      address,
      "https://scanner.example",
      1_800_000_000_000,
    );
    const signature = signEd25519(
      null,
      Buffer.from(challenge.message, "utf8"),
      privateKey,
    );

    expect(isAdminWalletAllowed(address)).toBe(true);
    expect(
      verifyAdminWalletSignature(
        address,
        challenge.message,
        Array.from(signature),
      ),
    ).toBe(true);
    expect(
      verifyAdminWalletSignature(
        address,
        `${challenge.message}\nchanged`,
        Array.from(signature),
      ),
    ).toBe(false);
    expect(challenge.message).toContain("Domain: scanner.example");
    expect(challenge.expiresAt.getTime()).toBe(1_800_000_300_000);
  });

  it("rejects unallowlisted wallets and invalid or tampered sessions", () => {
    const { address } = makeWallet();
    const otherWallet = makeWallet().address;
    process.env["SESSION_SECRET"] = SESSION_SECRET;
    process.env["ADMIN_WALLET_ALLOWLIST"] = address;

    const token = createAdminSessionToken(address, 1_800_000_000_000);
    expect(token).toBeTruthy();
    if (!token) throw new Error("Expected a session token");
    expect(getAdminWalletFromToken(token, 1_800_000_001_000)).toBe(address);
    expect(getAdminWalletFromToken(`${token}x`, 1_800_000_001_000)).toBeNull();
    expect(getAdminWalletFromToken(token, 1_800_000_000_000 + 8 * 60 * 60 * 1000)).toBeNull();
    expect(isAdminWalletAllowed(otherWallet)).toBe(false);
  });

  it("rejects requests without a session and accepts a valid signed session", () => {
    const { address } = makeWallet();
    process.env["SESSION_SECRET"] = SESSION_SECRET;
    process.env["ADMIN_WALLET_ALLOWLIST"] = address;
    const token = createAdminSessionToken(address);
    expect(token).toBeTruthy();

    const unauthorizedResponse = mockResponse();
    const unauthorizedNext = vi.fn();
    requireAdminWallet(
      mockRequest() as never,
      unauthorizedResponse,
      unauthorizedNext,
    );
    expect(unauthorizedResponse.status).toHaveBeenCalledWith(401);
    expect(unauthorizedNext).not.toHaveBeenCalled();

    const authorizedResponse = mockResponse();
    const authorizedNext = vi.fn();
    requireAdminWallet(
      mockRequest(token ?? undefined) as never,
      authorizedResponse,
      authorizedNext,
    );
    expect(authorizedNext).toHaveBeenCalledOnce();
    expect(authorizedResponse.locals.adminWalletAddress).toBe(address);
  });

  it("authenticates a wallet, protects routes, and persists certification actions", async () => {
    const { address, privateKey } = makeWallet();
    process.env["SESSION_SECRET"] = SESSION_SECRET;
    process.env["ADMIN_WALLET_ALLOWLIST"] = address;
    process.env["ADMIN_VAULT_ONLY"] = "true";
    process.env["VAULT_WALLET_ADDRESS"] = address;
    const unique = `admin_route_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const [testCaller] = await db
      .insert(callersTable)
      .values({
        discordUserId: unique,
        username: unique,
        displayName: "Admin Route Test",
        certificationStatus: "unqualified",
      })
      .returning();
    const testGroupProfile = await getOrCreateCallerGroupProfile(
      testCaller!,
      "default-guild",
    );
    await db.insert(callsTable).values(
      Array.from({ length: 10 }, (_, index) => ({
        callerId: testCaller!.id,
        mint: `AdminRouteMint${index}11111111111111111111111111`,
        symbol: `ROUTE${index}`,
        name: `Route Test Coin ${index}`,
        entryPriceUsd: 1,
        entryMarketCapUsd: 10_000,
        currentPriceUsd: index < 6 ? 1.2 : 0.8,
        currentMarketCapUsd: index < 6 ? 12_000 : 8_000,
        athPriceUsd: 1.5,
        athMarketCapUsd: 15_000,
        currentMultiplier: index < 6 ? 1.2 : 0.8,
        athMultiplier: 1.5,
        netReturnPct: index < 6 ? 20 : -20,
        isFirstCall: true,
        triggeredVaultBuy: false,
      })),
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    const origin = `http://127.0.0.1:${port}`;
    const baseUrl = `${origin}/api`;

    try {
      const unauthorized = await fetch(`${baseUrl}/admin/callers`);
      expect(unauthorized.status).toBe(401);
      const unauthorizedDetails = await fetch(`${baseUrl}/callers/1`);
      expect(unauthorizedDetails.status).toBe(401);
      const unauthorizedCertification = await fetch(
        `${baseUrl}/callers/1/certify`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ action: "approve" }),
        },
      );
      expect(unauthorizedCertification.status).toBe(401);
      const unauthorizedExceptionCertification = await fetch(
        `${baseUrl}/callers/1/certify`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ action: "approve_exception" }),
        },
      );
      expect(unauthorizedExceptionCertification.status).toBe(401);
      const unauthorizedManualPayoutCard = await fetch(
        `${baseUrl}/callers/1/manual-payout-card`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({
            amountUsd: 12.5,
            confirmedTransferSent: true,
            sendPrivate: true,
            sendServer: true,
          }),
        },
      );
      expect(unauthorizedManualPayoutCard.status).toBe(401);
      expect(
        await fetch(`${baseUrl}/admin/calls/1/market-chart`),
      ).toHaveProperty("status", 401);
      expect(
        await fetch(`${baseUrl}/admin/manual-actions?callerId=${testCaller!.id}`),
      ).toHaveProperty("status", 401);
      const unauthorizedManualAction = await fetch(
        `${baseUrl}/admin/manual-actions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({
            callId: 1,
            action: "caller_reward",
            amountUsd: 10,
          }),
        },
      );
      expect(unauthorizedManualAction.status).toBe(401);

      const rejectedOrigin = await fetch(
        `${baseUrl}/admin/auth/challenge`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://127.0.0.1:1",
          },
          body: JSON.stringify({ walletAddress: address }),
        },
      );
      expect(rejectedOrigin.status).toBe(403);
      const unallowlistedWallet = makeWallet().address;
      const rejectedWallet = await fetch(
        `${baseUrl}/admin/auth/challenge`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
          },
          body: JSON.stringify({ walletAddress: unallowlistedWallet }),
        },
      );
      expect(rejectedWallet.status).toBe(403);

      const challengeResponse = await fetch(
        `${baseUrl}/admin/auth/challenge`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
          },
          body: JSON.stringify({ walletAddress: address }),
        },
      );
      expect(challengeResponse.status).toBe(200);
      const challenge = (await challengeResponse.json()) as {
        nonce: string;
        message: string;
      };
      const signature = signEd25519(
        null,
        Buffer.from(challenge.message, "utf8"),
        privateKey,
      );
      const verificationBody = {
        walletAddress: address,
        nonce: challenge.nonce,
        signature: Array.from(signature),
      };
      const verificationResponse = await fetch(
        `${baseUrl}/admin/auth/verify`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
          },
          body: JSON.stringify(verificationBody),
        },
      );
      expect(verificationResponse.status).toBe(200);
      const cookie = verificationResponse.headers
        .get("set-cookie")
        ?.split(";")[0];
      expect(cookie).toContain("scanny_admin_session=");
      const [selectedCall] = await db
        .select()
        .from(callsTable)
        .where(eq(callsTable.callerId, testCaller!.id))
        .orderBy(callsTable.id);
      if (!selectedCall) throw new Error("Admin route test call was not saved.");
      const chartSpy = vi
        .spyOn(marketChart, "getPnlMarketCapCandles")
        .mockResolvedValue({
          candles: [
            {
              timeSec: Math.floor(selectedCall.calledAt.getTime() / 1000),
              open: 10_000,
              high: 12_000,
              low: 9_000,
              close: 11_000,
            },
          ],
          startTimeSec: Math.floor(selectedCall.calledAt.getTime() / 1000),
          endTimeSec: Math.floor(Date.now() / 1000),
        });
      const chartResponse = await fetch(
        `${baseUrl}/admin/calls/${selectedCall.id}/market-chart`,
        { headers: { cookie: cookie! } },
      );
      expect(chartResponse.status).toBe(200);
      const chartBody = (await chartResponse.json()) as {
        call: { id: number; calledAt: string; symbol: string };
        chart: { candles: unknown[] } | null;
      };
      expect(chartBody.call).toMatchObject({
        id: selectedCall.id,
        symbol: selectedCall.symbol,
        calledAt: selectedCall.calledAt.toISOString(),
      });
      expect(chartBody.chart?.candles).toHaveLength(1);
      expect(chartSpy).toHaveBeenCalledWith(
        selectedCall.mint,
        selectedCall.calledAt.toISOString(),
        null,
        true,
      );
      chartSpy.mockRestore();

      const notificationsBefore = await db
        .select()
        .from(treasuryPaymentNotificationsTable)
        .where(eq(treasuryPaymentNotificationsTable.callerId, testCaller!.id));
      const invalidAction = await fetch(`${baseUrl}/admin/manual-actions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          cookie: cookie!,
        },
        body: JSON.stringify({
          callId: selectedCall.id,
          action: "buy",
          amountUsd: 0,
        }),
      });
      expect(invalidAction.status).toBe(400);
      const actionKinds = ["buy", "sell", "caller_reward"] as const;
      for (const action of actionKinds) {
        const response = await fetch(`${baseUrl}/admin/manual-actions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            cookie: cookie!,
          },
          body: JSON.stringify({
            callId: selectedCall.id,
            action,
            amountUsd: 12.5,
            note: action === "caller_reward" ? "Manual record only" : undefined,
          }),
        });
        expect(response.status).toBe(201);
        const body = (await response.json()) as {
          action: string;
          actorWallet: string;
          callId: number;
          callerId: number;
          createdAt: string;
        };
        expect(body).toMatchObject({
          action,
          actorWallet: address,
          callId: selectedCall.id,
          callerId: testCaller!.id,
        });
        expect(Number.isNaN(Date.parse(body.createdAt))).toBe(false);
      }
      const savedActions = await db
        .select()
        .from(adminManualActionsTable)
        .where(eq(adminManualActionsTable.callerId, testCaller!.id));
      expect(savedActions.map((entry) => entry.action).sort()).toEqual(
        [...actionKinds].sort(),
      );
      expect(savedActions.every((entry) => entry.actorWallet === address)).toBe(true);
      const notificationsAfter = await db
        .select()
        .from(treasuryPaymentNotificationsTable)
        .where(eq(treasuryPaymentNotificationsTable.callerId, testCaller!.id));
      expect(notificationsAfter).toHaveLength(notificationsBefore.length);
      const manualActionList = await fetch(
        `${baseUrl}/admin/manual-actions?callerId=${testCaller!.id}`,
        { headers: { cookie: cookie! } },
      );
      expect(manualActionList.status).toBe(200);
      const manualActionBody = (await manualActionList.json()) as {
        entries: Array<{ action: string; callerUsername: string }>;
      };
      expect(manualActionBody.entries).toHaveLength(3);
      expect(manualActionBody.entries.every((entry) => entry.callerUsername === unique)).toBe(true);

      const callerListResponse = await fetch(`${baseUrl}/admin/callers`, {
        headers: { cookie: cookie! },
      });
      expect(callerListResponse.status).toBe(200);
      const callerList = (await callerListResponse.json()) as {
        entries: unknown[];
      };
      expect(callerList.entries).toBeInstanceOf(Array);

      const protectedDetail = await fetch(`${baseUrl}/callers/${testGroupProfile.id}`, {
        headers: { cookie: cookie! },
      });
      expect(protectedDetail.status).toBe(200);
      const unconfirmedManualPayoutCard = await fetch(
        `${baseUrl}/callers/${testGroupProfile.id}/manual-payout-card`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            cookie: cookie!,
          },
          body: JSON.stringify({
            amountUsd: 12.5,
            confirmedTransferSent: false,
            sendPrivate: true,
            sendServer: true,
          }),
        },
      );
      expect(unconfirmedManualPayoutCard.status).toBe(400);

      const approvalResponse = await fetch(
        `${baseUrl}/callers/${testGroupProfile.id}/certify`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            cookie: cookie!,
          },
          body: JSON.stringify({
            action: "approve",
            reason: "Approved in authenticated route test",
            actor: "untrusted-client-actor",
          }),
        },
      );
      expect(approvalResponse.status).toBe(200);
      const approvalBody = (await approvalResponse.json()) as {
        changed: boolean;
        notification: { status: string; platform: string };
      };
      expect(approvalBody.changed).toBe(true);
      expect(approvalBody.notification.status).toBe("skipped");
      expect(approvalBody.notification.platform).toBe("unknown");
      const exceptionForOtherCaller = await fetch(
        `${baseUrl}/callers/${testGroupProfile.id}/certify`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            cookie: cookie!,
          },
          body: JSON.stringify({ action: "approve_exception" }),
        },
      );
      expect(exceptionForOtherCaller.status).toBe(400);
      const [persistedCaller] = await db
        .select()
        .from(callerGroupProfilesTable)
        .where(eq(callerGroupProfilesTable.id, testGroupProfile.id));
      const [persistedAudit] = await db
        .select()
        .from(certificationAuditLogTable)
        .where(eq(certificationAuditLogTable.callerId, testCaller!.id));
      expect(persistedCaller?.certificationStatus).toBe("certified");
      expect(persistedCaller?.certifiedBy).toBe(address);
      expect(persistedAudit?.actor).toBe(address);
      expect(persistedAudit?.reason).toBe("Approved in authenticated route test");

      const repeatedApprovalResponse = await fetch(
        `${baseUrl}/callers/${testGroupProfile.id}/certify`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            cookie: cookie!,
          },
          body: JSON.stringify({ action: "approve" }),
        },
      );
      expect(repeatedApprovalResponse.status).toBe(200);
      const repeatedApproval = (await repeatedApprovalResponse.json()) as {
        changed: boolean;
      };
      expect(repeatedApproval.changed).toBe(false);
      const [auditCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(certificationAuditLogTable)
        .where(eq(certificationAuditLogTable.callerId, testCaller!.id));
      expect(auditCount?.count).toBe(1);

      const replayResponse = await fetch(`${baseUrl}/admin/auth/verify`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
        },
        body: JSON.stringify(verificationBody),
      });
      expect(replayResponse.status).toBe(401);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await db
        .delete(certificationAuditLogTable)
        .where(eq(certificationAuditLogTable.callerId, testCaller!.id));
      await db.delete(callsTable).where(eq(callsTable.callerId, testCaller!.id));
      await db.delete(callersTable).where(eq(callersTable.id, testCaller!.id));
    }
  });

  it("allows authenticated per-caller exceptions without changing the gate or other groups", async () => {
    const { address } = makeWallet();
    process.env["SESSION_SECRET"] = SESSION_SECRET;
    process.env["ADMIN_WALLET_ALLOWLIST"] = address;
    const unique = `exception_route_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const [caller] = await db.insert(callersTable).values({
      discordUserId: unique, username: unique, displayName: "Exception Test",
    }).returning();
    const profile = await getOrCreateCallerGroupProfile(caller!, "exception-test-group");
    const otherGroup = await getOrCreateCallerGroupProfile(caller!, "exception-other-group");
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      "content-type": "application/json", origin,
      cookie: `scanny_admin_session=${createAdminSessionToken(address)}`,
    };
    const update = (action: string, id = profile.id) =>
      fetch(`${origin}/api/callers/${id}/certify`, {
        method: "POST", headers,
        body: JSON.stringify({ action, reason: "Explicit test exception" }),
      });
    try {
      // No calls: regular approval must still fail.
      expect((await update("approve")).status).toBe(400);
      const response = await update("approve_exception");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        changed: true,
        caller: { certificationStatus: "certified", certifiedBy: address },
        evaluation: { meetsAllAutomatedCriteria: false },
        notification: { status: "skipped" },
      });
      expect((await update("approve", otherGroup.id)).status).toBe(400);
      const [untouched] = await db.select().from(callerGroupProfilesTable)
        .where(eq(callerGroupProfilesTable.id, otherGroup.id));
      expect(untouched?.certificationStatus).toBe("unqualified");
      expect((await update("approve_exception")).status).toBe(400);
      // Resending the welcome must not re-apply the failed automated gate.
      const resend = await update("approve");
      expect(resend.status).toBe(200);
      expect(await resend.json()).toMatchObject({ changed: false });
      const audit = await db.select().from(certificationAuditLogTable)
        .where(eq(certificationAuditLogTable.callerId, caller!.id));
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actor: address, reason: "Explicit test exception",
        previousStatus: "unqualified", newStatus: "certified",
        metricsSnapshot: { exception: "one_time_admin_approval" },
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()));
      await db.delete(certificationAuditLogTable).where(eq(certificationAuditLogTable.callerId, caller!.id));
      await db.delete(callerGroupProfilesTable).where(eq(callerGroupProfilesTable.callerId, caller!.id));
      await db.delete(callersTable).where(eq(callersTable.id, caller!.id));
    }
  });
});

describe("caller certification persistence", () => {
  it("persists manual approval and records the wallet in audit history", async () => {
    const { address } = makeWallet();
    const unique = `admin_approval_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const [caller] = await db
      .insert(callersTable)
      .values({
        discordUserId: unique,
        username: unique,
        displayName: "Admin Approval Test",
        certificationStatus: "unqualified",
      })
      .returning();
    const groupProfile = await getOrCreateCallerGroupProfile(
      caller!,
      "default-guild",
    );

    try {
      await db.insert(callsTable).values(
        Array.from({ length: 10 }, (_, index) => ({
          callerId: caller!.id,
          mint: `AdminApprovalMint${index}1111111111111111111111111`,
          symbol: `TEST${index}`,
          name: `Test Coin ${index}`,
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
        })),
      );

      const result = await approveCallerCertification(
        groupProfile.id,
        address,
        "Approved after manual review",
      );
      const [persisted] = await db
        .select()
        .from(callerGroupProfilesTable)
        .where(eq(callerGroupProfilesTable.id, groupProfile.id));
      const [audit] = await db
        .select()
        .from(certificationAuditLogTable)
        .where(eq(certificationAuditLogTable.callerId, caller!.id));

      expect(result.caller.certificationStatus).toBe("certified");
      expect(persisted?.certificationStatus).toBe("certified");
      expect(persisted?.certifiedBy).toBe(address);
      expect(audit?.newStatus).toBe("certified");
      expect(audit?.actor).toBe(address);
      expect(audit?.reason).toBe("Approved after manual review");
      expect(audit?.metricsSnapshot).toMatchObject({
        totalCallsCount: 10,
        hitRatePct: 60,
      });
    } finally {
      await db
        .delete(certificationAuditLogTable)
        .where(eq(certificationAuditLogTable.callerId, caller!.id));
      await db.delete(callsTable).where(eq(callsTable.callerId, caller!.id));
      await db.delete(callersTable).where(eq(callersTable.id, caller!.id));
    }
  });
});
