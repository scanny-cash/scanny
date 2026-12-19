import { describe, expect, it } from "vitest";
import { findCallerServerDestination } from "../services/certificationNotifications";

describe("caller monetization announcement destination", () => {
  it("uses the most recent Discord call channel with real guild identifiers", () => {
    const calls = [
      { guildId: "default-guild", channelId: "#alpha-calls" },
      { guildId: "1582962586603757627", channelId: "1582962586603757628" },
    ];

    expect(findCallerServerDestination(calls, "discord")).toEqual(calls[1]);
  });

  it("uses a Telegram group call and ignores private-chat calls", () => {
    const calls = [
      { guildId: "telegram-private", channelId: "telegram:123456" },
      { guildId: "telegram:-1001234567890", channelId: "telegram:-1001234567890" },
    ];

    expect(findCallerServerDestination(calls, "telegram")).toEqual(calls[1]);
  });

  it("does not invent a server destination when none was recorded", () => {
    expect(
      findCallerServerDestination(
        [{ guildId: "telegram-private", channelId: "telegram:123456" }],
        "telegram",
      ),
    ).toBeNull();
  });
});
