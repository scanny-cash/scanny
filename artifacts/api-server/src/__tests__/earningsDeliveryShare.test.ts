import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupCaller } from "../services/callerGroupService";
import { verifyEarningsCardShareToken } from "../services/earningsCardShare";
import { resolveCardShareRedirect } from "../services/cardShareLinks";
import { db, cardShareLinksTable } from "@workspace/db";
import { eq } from "drizzle-orm";

const delivery = vi.hoisted(() => ({
  discord: vi.fn().mockResolvedValue(undefined),
  telegram: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../services/discordBot", () => ({
  sendDiscordManualPayoutCard: delivery.discord,
}));
vi.mock("../services/telegramBot", () => ({
  sendTelegramManualPayoutCard: delivery.telegram,
}));
vi.mock("../services/certificationNotifications", () => ({
  getCallerServerDestination: vi.fn().mockResolvedValue({
    guildId: "test-group",
    channelId: "test-channel",
  }),
}));
vi.mock("../services/pnlCard", () => ({
  generateEarningsCardImage: vi.fn().mockResolvedValue(Buffer.from("test-image")),
}));
vi.mock("../services/operationsHealth", () => ({
  recordOperationSignal: vi.fn(),
}));
import { sendManualPayoutCard } from "../services/manualPayoutCardNotifications";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("earnings card delivery share buttons", () => {
  it.each([
    ["Discord", "123456789012345678"],
    ["Telegram", "telegram:123456"],
  ] as const)("includes a matching public preview in both %s deliveries", async (platform, userId) => {
    vi.stubEnv("SESSION_SECRET", "earnings-delivery-test-secret-at-least-32-characters");
    vi.stubEnv("SCANNY_PUBLIC_URL", "https://private-admin.example");
    const caller: GroupCaller = {
      id: 1, callerId: 1, discordUserId: userId, username: "testcaller",
      displayName: "Test Caller", avatarUrl: null, guildId: "test-group",
      payoutWallet: null, certificationStatus: "certified", certifiedAt: null,
      certifiedBy: null, certificationNotes: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const result = await sendManualPayoutCard({
      caller, amountUsd: 125.5, sendPrivate: true, sendServer: true,
    });
    expect(result.status).toBe("sent");
    const sender = platform === "Discord" ? delivery.discord : delivery.telegram;
    expect(sender).toHaveBeenCalledTimes(2);
    const token = new URL(sender.mock.calls[0][3]).pathname.split("/").at(-2)!;
    const target = await resolveCardShareRedirect(token, "earnings");
    await db.delete(cardShareLinksTable).where(eq(cardShareLinksTable.token, token));
    for (const args of sender.mock.calls) {
      expect(args[3].length).toBeLessThanOrEqual(512);
      const intent = new URL(target!);
      expect(intent.searchParams.get("text")).toBe(
        `I just earned $125.50 calling coins on ${platform} via @ScannyBot!`,
      );
      const preview = new URL(intent.searchParams.get("url")!);
      expect(preview.origin).toBe("https://scannycards.fun");
      expect(preview.pathname).toMatch(/^\/api\/share\/earnings\//);
      expect(verifyEarningsCardShareToken(preview.pathname.split("/").at(-1)!))
        .toMatchObject({ amountUsd: 125.5 });
      expect(intent.toString()).not.toContain("private-admin");
    }
    expect(sender.mock.calls[0][3]).toBe(sender.mock.calls[1][3]);
  });
});
