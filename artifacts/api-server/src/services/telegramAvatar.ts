import { logger } from "../lib/logger";
import { normalizeImageToPng } from "./imageNormalization";

interface TelegramApiResponse<T> {
  ok: boolean;
  result: T;
}

interface TelegramProfilePhotos {
  photos: { file_id: string; width: number; height: number }[][];
}

interface TelegramFile {
  file_path?: string;
}

type CachedAvatar = {
  expiresAt: number;
  result: Promise<string | null>;
};

const MAX_AVATAR_CACHE_ENTRIES = 500;
const AVATAR_CACHE_TTL_MS = 5 * 60_000;
const EMPTY_AVATAR_CACHE_TTL_MS = 60_000;
const MAX_TELEGRAM_AVATAR_BYTES = 1_000_000;
const avatarCache = new Map<string, CachedAvatar>();

function warnAvatarFailure(reason: string): void {
  logger.warn({ reason }, "Telegram profile photo could not be loaded");
}

function cacheAvatar(userId: string, result: Promise<string | null>): void {
  if (avatarCache.size >= MAX_AVATAR_CACHE_ENTRIES) {
    const oldestUserId = avatarCache.keys().next().value;
    if (oldestUserId) avatarCache.delete(oldestUserId);
  }
  avatarCache.set(userId, {
    expiresAt: Date.now() + AVATAR_CACHE_TTL_MS,
    result,
  });
  void result.then((dataUri) => {
    const entry = avatarCache.get(userId);
    if (entry?.result === result && !dataUri) {
      entry.expiresAt = Date.now() + EMPTY_AVATAR_CACHE_TTL_MS;
    }
  });
}

async function readResponseWithinLimit(
  response: Response,
): Promise<Buffer | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_TELEGRAM_AVATAR_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return totalBytes ? Buffer.concat(chunks, totalBytes) : null;
}

async function telegramApi<T>(
  token: string,
  method: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(
    `https://api.telegram.org/bot${token}/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2500),
    },
  );
  if (!response.ok) throw new Error("Telegram avatar lookup failed.");
  const payload = (await response.json()) as TelegramApiResponse<T>;
  if (!payload.ok) throw new Error("Telegram avatar lookup failed.");
  return payload.result;
}

async function fetchTelegramAvatarDataUri(
  token: string,
  userId: string,
): Promise<string | null> {
  try {
    const numericUserId = Number(userId);
    if (!Number.isSafeInteger(numericUserId) || numericUserId <= 0) return null;
    const profile = await telegramApi<TelegramProfilePhotos>(
      token,
      "getUserProfilePhotos",
      { user_id: numericUserId, limit: 1 },
    );
    const photos = profile.photos[0];
    if (!photos?.length) return null;
    const largestPhoto = photos.reduce((largest, photo) =>
      photo.width * photo.height > largest.width * largest.height
        ? photo
        : largest,
    );
    const file = await telegramApi<TelegramFile>(token, "getFile", {
      file_id: largestPhoto.file_id,
    });
    if (
      !file.file_path ||
      file.file_path.split("/").some((part) => part === ".." || !part)
    ) {
      warnAvatarFailure("invalid_file_path");
      return null;
    }

    const filePath = file.file_path
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    const response = await fetch(
      `https://api.telegram.org/file/bot${token}/${filePath}`,
      {
        signal: AbortSignal.timeout(2500),
        redirect: "error",
        headers: { Accept: "image/png,image/jpeg,image/webp" },
      },
    );
    if (!response.ok) {
      warnAvatarFailure("file_http_error");
      return null;
    }
    const contentType = response.headers.get("content-type") ?? "";
    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_TELEGRAM_AVATAR_BYTES) {
      await response.body?.cancel();
      warnAvatarFailure("file_too_large");
      return null;
    }

    const image = await readResponseWithinLimit(response);
    if (!image) {
      warnAvatarFailure("empty_or_oversized_file");
      return null;
    }
    const png = await normalizeImageToPng(
      image,
      contentType,
      MAX_TELEGRAM_AVATAR_BYTES,
    );
    if (!png) {
      warnAvatarFailure("unsupported_image");
      return null;
    }
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    warnAvatarFailure("request_error");
    return null;
  }
}

export function getTelegramAvatarDataUri(
  rawTelegramUserId: string | number,
): Promise<string | null> {
  const userId = String(rawTelegramUserId).replace(/^telegram:/, "");
  if (!/^\d+$/.test(userId)) return Promise.resolve(null);
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  if (!token) return Promise.resolve(null);

  const cached = avatarCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  if (cached) avatarCache.delete(userId);

  const result = fetchTelegramAvatarDataUri(token, userId);
  cacheAvatar(userId, result);
  return result;
}

export function getAttributedTelegramAvatarDataUri(
  attributedCallerDiscordUserId: string | null | undefined,
): Promise<string | null> {
  const match = attributedCallerDiscordUserId?.match(/^telegram:(\d+)$/);
  return match ? getTelegramAvatarDataUri(match[1]!) : Promise.resolve(null);
}
