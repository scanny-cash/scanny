import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FIELDS } from "../../../../shared/scanDisplay.mjs";
import {
  ADMIN_SESSION_COOKIE,
  createAdminSessionToken,
  type AdminSessionInput,
} from "../services/adminWalletAuth";
import { getScanDisplayFields } from "../services/scanDisplay";
import scanDisplayRouter from "../routes/scanDisplay";

const { query, installed } = vi.hoisted(() => ({
  query: vi.fn<(sql: string, params: unknown[]) => Promise<{ rows: unknown[][] }>>(),
  installed: ["123456789012345678", "234567890123456789"],
}));
vi.mock("../services/discordBot", () => ({
  getInstalledGuilds: () => installed.map((id) => ({ id })),
}));
vi.mock("@workspace/db", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return { db: drizzle(query) };
});

const user = { discordUserId: "345678901234567890" };
const wallet = { walletAddress: "11111111111111111111111111111111" };
const owner: AdminSessionInput = { ...user, role: "owner", guildIds: [installed[0]], memberGuildIds: [...installed] };
const fields = [...DEFAULT_FIELDS].reverse();
const custom = { fields, customized: true };
const defaults = { fields: DEFAULT_FIELDS, customized: false };
const saved = new Map<string, unknown>();
const app = express();
app.use(express.json());
app.use("/api", scanDisplayRouter);
let server: ReturnType<typeof app.listen>;
let origin: string;

beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  origin = `http://127.0.0.1:${address.port}`;
});

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "display-preference-session-test-only".repeat(2));
  vi.stubEnv("ADMIN_VAULT_ONLY", "false");
  vi.stubEnv("ADMIN_WALLET_ALLOWLIST", "");
  vi.stubEnv("ADMIN_ALLOWED_ORIGINS", origin);
  saved.clear();
  // Exercise Drizzle's real SQL generation and JSONB conversion without a live DB.
  query.mockReset().mockImplementation(async (sql, params) => {
    const scope = String(params[0]);
    if (sql.startsWith("select")) {
      return { rows: saved.has(scope) ? [[saved.get(scope)]] : [] };
    }
    if (sql.startsWith("insert")) saved.set(scope, JSON.parse(String(params[1])));
    else if (sql.startsWith("delete")) saved.delete(scope);
    else throw new Error("Unexpected query");
    return { rows: [] };
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => err ? reject(err) : resolve()),
  );
});

function request(session: AdminSessionInput | null, scope = "me", method = "GET",
  body?: unknown, extra: Record<string, string> = {}, suffix = "") {
  const cookie = session ? `${ADMIN_SESSION_COOKIE}=${createAdminSessionToken(session)}` : "";
  return fetch(`${origin}/api/scan-display${suffix}?scope=${scope}`, {
    method,
    headers: {
      Cookie: cookie,
      "Content-Type": "application/json",
      ...(method === "GET" ? {} : { Origin: origin }),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("scan display preferences", () => {
  it("derives the private scope from the signed account and keeps wallets and users isolated", async () => {
    expect(await (await request(user)).json()).toEqual(defaults);
    const result = await request({ ...wallet, ...user }, "me", "PUT", { fields });
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(await result.json()).toEqual(custom);
    expect([...saved.keys()]).toEqual([`discord:${user.discordUserId}`]);
    expect(await (await request(user)).json()).toEqual(custom);
    expect(await (await request({ discordUserId: "999999999999999999" })).json()).toEqual(defaults);
    expect(await (await request(wallet)).json()).toEqual(defaults);
    expect(await (await request(wallet, "me", "PUT", { fields })).json()).toEqual(custom);
    expect(await getScanDisplayFields(`wallet:${wallet.walletAddress}`)).toEqual(fields);
    expect(await (await request(user, "me", "DELETE")).json()).toEqual(defaults);
    expect(await (await request(user)).json()).toEqual(defaults);
    expect([...saved.keys()]).toEqual([`wallet:${wallet.walletAddress}`]);
  });

  it("shares the installed guild's setting with team and exact administrators only", async () => {
    const team: AdminSessionInput = { ...user, role: "team" };
    expect(await (await request(owner, installed[0], "PUT", { fields })).json()).toEqual(custom);
    expect(await (await request(team, installed[0])).json()).toEqual(custom);
    expect(await (await request(owner, "me")).json()).toEqual(defaults);
    expect(await getScanDisplayFields(`guild:${installed[0]}`)).toEqual(fields);
    expect(await (await request(team, installed[1], "PUT", { fields })).json()).toEqual(custom);
    expect(await (await request(owner, installed[0], "DELETE")).json()).toEqual(defaults);
    expect([...saved.keys()]).toEqual([`guild:${installed[1]}`]);
  });

  it("preserves an explicit empty list separately from reset", async () => {
    const empty = { fields: [], customized: true };
    expect(await (await request(user, "me", "PUT", { fields: [] })).json()).toEqual(empty);
    expect(await (await request(user)).json()).toEqual(empty);
    expect(await getScanDisplayFields(`discord:${user.discordUserId}`)).toEqual([]);
    expect(await (await request(user, "me", "DELETE")).json()).toEqual(defaults);
  });

  it.each(["GET", "PUT", "DELETE"])("denies unauthorized %s before accessing preferences", async (method) => {
    const body = method === "PUT" ? { fields } : undefined;
    const attempt = (session: AdminSessionInput | null, scope: string, headers?: Record<string, string>) =>
      request(session, scope, method, body, headers);
    expect((await attempt(null, "me")).status).toBe(401);
    expect((await attempt(user, "me", { Cookie: `${ADMIN_SESSION_COOKIE}=invalid` })).status).toBe(401);
    expect((await attempt(owner, installed[0], { Origin: "https://other.test" })).status).toBe(403);
    if (method !== "GET") expect((await attempt(user, "me", { Origin: "" })).status).toBe(403);
    expect((await attempt(owner, installed[1])).status).toBe(403);
    expect((await attempt({ ...user, memberGuildIds: installed }, installed[0])).status).toBe(403);
    expect((await attempt({ ...owner, role: "viewer" }, installed[0])).status).toBe(403);
    expect((await attempt({ ...user, role: "team" }, "999999999999999999")).status).toBe(403);
    expect((await attempt(user, "me&scope=me")).status).toBe(400);
    expect((await attempt(user, "me&discordUserId=42")).status).toBe(400);
    expect((await attempt(user, "discord:42")).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects invalid lists, identity claims and non-JSON bodies before writing", async () => {
    for (const input of [{}, { fields: "price" }, { fields: ["unknown-field"] }, { fields: [false] },
      { fields: [...fields, ...fields] }, { fields, scope: "guild:42" }, { fields, walletAddress: wallet.walletAddress }]) {
      expect((await request(user, "me", "PUT", input)).status).toBe(400);
    }
    expect((await request(user, "me", "PUT", { fields }, { "Content-Type": "text/plain" })).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("falls back safely for stale or unavailable settings and reports unsuccessful saves", async () => {
    const key = `discord:${user.discordUserId}`;
    saved.set(key, ["removed-field"]);
    expect(await getScanDisplayFields(key)).toEqual(DEFAULT_FIELDS);
    expect(await (await request(user)).json()).toEqual(defaults);
    query.mockRejectedValue(new Error("database unavailable"));
    expect(await getScanDisplayFields(key)).toEqual(DEFAULT_FIELDS);
    expect((await request(user, "me", "PUT", { fields })).status).toBe(503);
    expect((await request(user, "me", "DELETE")).status).toBe(503);
  });

  it("bounds lookup latency when a display read stalls", async () => {
    vi.useFakeTimers();
    query.mockImplementationOnce(() => new Promise(() => {}));
    const pending = getScanDisplayFields("guild:1");
    await vi.advanceTimersByTimeAsync(250);
    expect(await pending).toEqual(DEFAULT_FIELDS);
  });
});

describe("recent scan previews", () => {
  const recent = (session: AdminSessionInput | null, scope = "me", headers = {}) =>
    request(session, scope, "GET", undefined, headers, "/recent");
  const snapshot = {
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    name: "Token", symbol: "TKN", riskLevel: "low", riskScore: 15,
    priceUsd: 0.01, marketCapUsd: 15000, liquidityUsd: 1000, fdvUsd: 15000,
    volume5mUsd: 100, volume24hUsd: 2500, priceChange5m: 1, buys5m: 10, sells5m: 5,
    pairCreatedAt: null, solanaTrackerMetrics: null, deployerAddress: wallet.walletAddress,
    analyticsWarning: "provider-sensitive debugging details",
    imageUrl: "https://private.example/photo",
    links: { dexscreener: "https://private.example/token", website: "https://private.example/site" },
    _botContext: { discordUserId: user.discordUserId, displayName: "Private User" },
    _botAttribution: { username: "secret-sender" },
  };

  it("returns safe canonical sections from stored scans, skipping malformed snapshots", async () => {
    const scannedAt = new Date("2026-01-01T00:00:00Z");
    query.mockResolvedValueOnce({ rows: [
      [8, scannedAt, null],
      [7, scannedAt, { ...snapshot, mint: "bad" }],
      [6, scannedAt, { ...snapshot, solanaTrackerMetrics: { topHolderPercentages: ["not numeric"] } }],
      [5, scannedAt, snapshot],
    ] });
    const result = await recent({ ...user, role: "team", ...wallet });
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toContain("no-store");
    const data = await result.json() as { scans: { card: {
      sections: { fieldIds: string[]; lines: unknown[] }[];
    } }[] };
    expect(data.scans).toMatchObject([{ id: 5, scannedAt: scannedAt.toISOString(),
      card: { mint: snapshot.mint, heading: expect.any(Array), warning: expect.any(String) } }]);
    const sections = data.scans[0]!.card.sections;
    expect(sections.flatMap(({ fieldIds }) => fieldIds)).toEqual(expect.arrayContaining([
      "risk", "price", "liquidity", "marketCap", "deployer", "chartLinks", "moreLinks",
    ]));
    for (const section of sections) expect(section.fieldIds).toHaveLength(section.lines.length);
    const payload = JSON.stringify(data);
    for (const value of ["rawSnapshot", "_bot", "private.example", "provider-sensitive", "secret-sender",
      "Private User", user.discordUserId, wallet.walletAddress, "1111…1111", "thumbnailUrl", "footerIconUrl"]) {
      expect(payload).not.toContain(value);
    }
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain('"token_scans"."scanned_by_discord_id" = $1');
    expect(sql).toContain('order by "token_scans"."scanned_at" desc, "token_scans"."id" desc');
    expect(params).toEqual([user.discordUserId, 10]);
  });

  it("queries only the installed managed guild, or numeric Discord guilds for a team wallet", async () => {
    expect(await (await recent(owner, installed[0])).json()).toEqual({ scans: [] });
    expect(query.mock.calls[0]![0]).toContain('"token_scans"."guild_id" = $1');
    expect(query.mock.calls[0]![1]).toEqual([installed[0], 10]);
    expect(await (await recent({ ...wallet, role: "team" })).json()).toEqual({ scans: [] });
    expect(query.mock.calls[1]![0]).toContain(`"token_scans"."guild_id" ~ '^[1-9][0-9]{0,19}$'`);
    expect(query.mock.calls[1]![1]).toEqual([10]);
  });

  it("denies other scopes and never reads history for an unlinked viewer wallet", async () => {
    expect((await recent(null)).status).toBe(401);
    expect((await recent(owner, installed[1])).status).toBe(403);
    expect((await recent({ ...user, role: "team" }, "999999999999999999")).status).toBe(403);
    expect((await recent(user, "me&discordUserId=42")).status).toBe(400);
    expect((await recent(user, "me", { Origin: "https://other.test" })).status).toBe(403);
    expect(await (await recent(wallet)).json()).toEqual({ scans: [] });
    expect(query).not.toHaveBeenCalled();
  });
});
