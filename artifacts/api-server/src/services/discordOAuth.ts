import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { logger } from "../lib/logger";
import { discordTeamOrigin } from "./adminWalletAuth";

const DISCORD_API = "https://discord.com/api/v10";
const STATE_TTL_MS = 10 * 60 * 1000;

export interface DiscordUser {
  id: string;
  username: string;
  globalName: string | null;
}

export interface DiscordResolvedIdentity {
  user: DiscordUser;
  role: "team" | "owner" | "viewer";
  /** Installed guilds this user owns or administers. */
  guildIds: string[];
  /** Installed guilds this user is a member of (includes owned ones). */
  memberGuildIds: string[];
}

export function isDiscordOAuthConfigured(): boolean {
  return Boolean(
    process.env["DISCORD_CLIENT_ID"] &&
      process.env["DISCORD_CLIENT_SECRET"] &&
      process.env["DISCORD_BOT_TOKEN"],
  );
}

export function discordRedirectUri(origin: string): string {
  return `${origin}/api/admin/auth/discord/callback`;
}

// Derive a per-flow signing key. The browser holds only the random salt,
// while the server secret stays private and the state travels via Discord.
function signState(secret: string, browserNonce: string, body: string): string {
  const key = hkdfSync("sha256", secret, browserNonce, "scanny:discord-oauth", 32);
  return createHmac("sha256", Buffer.from(key)).update(body).digest("base64url");
}

export function createOAuthState(origin: string, browserNonce: string, now = Date.now()): string {
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET is not configured");
  const body = Buffer.from(
    JSON.stringify({ n: randomBytes(16).toString("base64url"), o: origin, e: now + STATE_TTL_MS }),
  ).toString("base64url");
  const sig = signState(secret, browserNonce, body);
  return `${body}.${sig}`;
}

export function verifyOAuthState(state: string, origin: string, browserNonce: string, now = Date.now()): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(browserNonce)) return false;
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) return false;
  const [body, sig, extra] = state.split(".");
  if (!body || !sig || extra !== undefined) return false;
  const expected = Buffer.from(signState(secret, browserNonce, body));
  const provided = Buffer.from(sig);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      o?: unknown;
      e?: unknown;
    };
    return parsed.o === origin && typeof parsed.e === "number" && parsed.e > now;
  } catch {
    return false;
  }
}

export function discordAuthorizeUrl(origin: string, state: string): string {
  const clientId = process.env["DISCORD_CLIENT_ID"]!;
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", discordRedirectUri(origin));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", discordTeamOrigin() ? "identify" : "identify guilds");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

interface DiscordTokenResponse {
  access_token?: string;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

export async function exchangeDiscordCode(
  code: string,
  origin: string,
): Promise<string> {
  const body = new URLSearchParams({
    client_id: process.env["DISCORD_CLIENT_ID"]!,
    client_secret: process.env["DISCORD_CLIENT_SECRET"]!,
    grant_type: "authorization_code",
    code,
    redirect_uri: discordRedirectUri(origin),
  });
  const response = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const payload = (await response.json()) as DiscordTokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new Error(
      `Discord token exchange failed: ${payload.error_description ?? payload.error ?? response.status}`,
    );
  }
  return payload.access_token;
}

async function fetchDiscordUser(accessToken: string): Promise<DiscordUser> {
  const response = await fetch(`${DISCORD_API}/users/@me`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Discord user lookup failed: HTTP ${response.status}`);
  const payload = (await response.json()) as {
    id: string;
    username: string;
    global_name?: string | null;
  };
  return {
    id: payload.id,
    username: payload.username,
    globalName: payload.global_name ?? null,
  };
}

interface DiscordGuildMembership {
  id: string;
  name: string;
  owner: boolean;
  permissions?: string;
}

async function fetchUserGuilds(accessToken: string): Promise<DiscordGuildMembership[]> {
  const response = await fetch(`${DISCORD_API}/users/@me/guilds`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return [];
  return (await response.json()) as DiscordGuildMembership[];
}

/** Member user IDs of the Discord application's team (owner + admins). */
export async function fetchDiscordTeamMemberIds(): Promise<string[]> {
  const botToken = process.env["DISCORD_BOT_TOKEN"];
  if (!botToken) return [];
  const response = await fetch(`${DISCORD_API}/oauth2/applications/@me`, {
    headers: { authorization: `Bot ${botToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Discord team lookup failed");
  const app = (await response.json()) as {
    id: string;
    owner?: { id?: string };
    team?: { members?: { membership_state: number; user?: { id?: string } }[] };
  };
  if (app.id !== process.env["DISCORD_CLIENT_ID"]) throw new Error("Discord application mismatch");
  const ids = new Set<string>();
  for (const member of app.team?.members ?? []) {
    if (member.membership_state === 2 && member.user?.id) ids.add(member.user.id);
  }
  if (!app.team && !discordTeamOrigin() && app.owner?.id) ids.add(app.owner.id);
  return [...ids];
}

let membership: { expires: number; ids: Promise<string[]> } | undefined;
export async function isCurrentTeamMember(id: string) {
  if (!membership || membership.expires <= Date.now()) {
    membership = { expires: Date.now() + 60_000, ids: fetchDiscordTeamMemberIds().catch(() => []) };
  }
  return (await membership.ids).includes(id);
}

const ADMINISTRATOR_BIT = 8n;

function isGuildOwner(membership: DiscordGuildMembership): boolean {
  if (membership.owner) return true;
  try {
    const permissions = BigInt(membership.permissions ?? "0");
    return (permissions & ADMINISTRATOR_BIT) === ADMINISTRATOR_BIT;
  } catch {
    return false;
  }
}

/**
 * Resolve a Discord OAuth identity to a Scanny role.
 * team   - member of the app's Discord team (always full admin)
 * owner  - owns (or administers) a server the bot is installed in
 * viewer - anyone else who completed Discord sign-in
 */
export async function resolveDiscordIdentity(
  accessToken: string,
): Promise<DiscordResolvedIdentity> {
  if (discordTeamOrigin()) {
    const user = await fetchDiscordUser(accessToken);
    const accepted = await isCurrentTeamMember(user.id);
    return { user, role: accepted ? "team" : "viewer", guildIds: [], memberGuildIds: [] };
  }
  const { getInstalledGuilds } = await import("./discordBot");
  const [user, guilds] = await Promise.all([
    fetchDiscordUser(accessToken),
    fetchUserGuilds(accessToken),
  ]);

  let teamIds: string[] = [];
  try {
    teamIds = await fetchDiscordTeamMemberIds();
  } catch (err) {
    logger.warn({ err }, "Could not read the Discord application team");
  }

  const installed = new Set(getInstalledGuilds().map((guild) => guild.id));
  // Keep every guild the user belongs to in the session; the server decides
  // what is installed right now. That lets an owner install the bot on a
  // server it is not in yet.
  const ownedAll = guilds.filter((guild) => isGuildOwner(guild)).map((guild) => guild.id);
  const memberAll = guilds.map((guild) => guild.id);
  const ownedInstalled = ownedAll.filter((id) => installed.has(id));
  const memberInstalled = memberAll.filter((id) => installed.has(id));

  if (teamIds.includes(user.id)) {
    return {
      user,
      role: "team",
      guildIds: ownedAll,
      memberGuildIds: memberAll,
    };
  }
  if (ownedInstalled.length > 0) {
    return {
      user,
      role: "owner",
      guildIds: ownedAll,
      memberGuildIds: memberAll,
    };
  }
  return {
    user,
    role: "viewer",
    guildIds: ownedAll,
    memberGuildIds: memberAll,
  };
}
