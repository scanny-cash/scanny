import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAttributedTelegramAvatarDataUri,
  getTelegramAvatarDataUri,
} from "../services/telegramAvatar";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Telegram profile avatars", () => {
  it("loads and caches the attributed Telegram user's photo", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
    const webp = await sharp({
      create: {
        width: 12,
        height: 12,
        channels: 3,
        background: "#e43f5a",
      },
    })
      .webp()
      .toBuffer();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { photos: [[{ file_id: "file-1", width: 12, height: 12 }]] },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { file_path: "photos/profile.webp" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(webp, { headers: { "content-type": "image/webp" } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const avatar = await getAttributedTelegramAvatarDataUri("telegram:700123");
    const cachedAvatar = await getTelegramAvatarDataUri(700123);

    expect(avatar).toMatch(/^data:image\/png;base64,/);
    expect(cachedAvatar).toBe(avatar);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      user_id: 700123,
    });
    expect(avatar).not.toContain("test-token");
    expect(avatar).not.toContain("photos/profile.webp");
  });

  it("fails safely for oversized Telegram profile-photo files", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { photos: [[{ file_id: "file-2", width: 20, height: 20 }]] },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ ok: true, result: { file_path: "photos/large.png" } }),
      )
      .mockResolvedValueOnce(
        new Response("oversized", {
          headers: {
            "content-type": "image/png",
            "content-length": "1000001",
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getTelegramAvatarDataUri("700124")).resolves.toBeNull();
    await expect(getTelegramAvatarDataUri("700124")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not resolve non-Telegram identities as Telegram photos", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      getAttributedTelegramAvatarDataUri("discord-user"),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
