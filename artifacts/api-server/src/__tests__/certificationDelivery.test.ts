import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupCaller } from "../services/callerGroupService";

const mocks = vi.hoisted(() => ({
  render: vi.fn(),
  discordDm: vi.fn(),
  discordPublic: vi.fn(),
  telegramDm: vi.fn(),
  telegramPublic: vi.fn(),
  destinations: [] as { guildId: string; channelId: string }[],
}));
vi.mock("@workspace/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({
    orderBy: () => ({ limit: async () => mocks.destinations }),
  }) }) }) },
}));
vi.mock("../services/monetizationCard", () => ({
  generateMonetizationCardImage: mocks.render,
}));
vi.mock("../services/discordBot", () => ({
  sendDiscordMonetizationWelcome: mocks.discordDm,
  sendDiscordMonetizationAnnouncement: mocks.discordPublic,
}));
vi.mock("../services/telegramBot", () => ({
  sendTelegramMonetizationWelcome: mocks.telegramDm,
  sendTelegramMonetizationAnnouncement: mocks.telegramPublic,
}));
vi.mock("../services/telegramAvatar", () => ({
  getTelegramAvatarDataUri: vi.fn().mockResolvedValue(null),
}));
vi.mock("../services/operationsHealth", () => ({
  recordOperationSignal: vi.fn(),
}));
import { notifyCallerMonetized } from "../services/certificationNotifications";

const caller: GroupCaller = {
  id: 1, callerId: 1, discordUserId: "123456789012345678",
  username: "testcaller", displayName: "Test Caller", avatarUrl: null,
  guildId: "123456789012345679", payoutWallet: null,
  certificationStatus: "certified", certifiedAt: new Date(), certifiedBy: "admin",
  certificationNotes: "One-time exception", createdAt: new Date(), updatedAt: new Date(),
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.destinations = [{ guildId: caller.guildId, channelId: "123456789012345680" }];
  mocks.render.mockResolvedValue(Buffer.from("card"));
  const complete = { messageSent: true, cardSent: true };
  for (const send of [mocks.discordDm, mocks.discordPublic, mocks.telegramDm, mocks.telegramPublic]) {
    send.mockResolvedValue(complete);
  }
});

describe("monetization welcome delivery", () => {
  it.each(["discord", "telegram"] as const)("sends exception welcomes privately and publicly on %s", async (platform) => {
    const telegram = platform === "telegram";
    if (telegram) mocks.destinations = [{ guildId: "telegram:-100123", channelId: "telegram:-100123" }];
    const result = await notifyCallerMonetized({
      ...caller, discordUserId: telegram ? "telegram:123456" : caller.discordUserId,
    });
    expect(result.status).toBe("sent");
    expect(telegram ? mocks.telegramDm : mocks.discordDm).toHaveBeenCalledOnce();
    expect(telegram ? mocks.telegramPublic : mocks.discordPublic).toHaveBeenCalledOnce();
  });

  it.each(["discord", "telegram"] as const)("still delivers %s text when rendering fails", async (platform) => {
    mocks.render.mockRejectedValue(new Error("Missing card asset"));
    const telegram = platform === "telegram";
    if (telegram) mocks.destinations = [{ guildId: "telegram:-100123", channelId: "telegram:-100123" }];
    const dm = telegram ? mocks.telegramDm : mocks.discordDm;
    const announcement = telegram ? mocks.telegramPublic : mocks.discordPublic;
    dm.mockResolvedValue({ messageSent: true, cardSent: false });
    announcement.mockResolvedValue({ messageSent: true, cardSent: false });
    const result = await notifyCallerMonetized({
      ...caller, discordUserId: telegram ? "telegram:123456" : caller.discordUserId,
    });
    expect(result.status).toBe("partial");
    expect(result.message).toContain("Private DM: text sent, card failed");
    expect(result.message).toContain("Server/group: text sent, card failed");
    expect(dm.mock.calls[0].at(-1)).toBeUndefined();
    expect(announcement.mock.calls[0].at(-1)).toBeUndefined();
  });

  it("does not block the public announcement if a private DM fails", async () => {
    mocks.discordDm.mockRejectedValue(new Error("DM disabled"));
    const result = await notifyCallerMonetized(caller);
    expect(result.status).toBe("partial");
    expect(mocks.discordPublic).toHaveBeenCalledOnce();
  });
});
