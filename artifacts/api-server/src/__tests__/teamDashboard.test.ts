import express from "express";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { dashboardAccessGuard } from "../lib/dashboardAccessGuard";
import adminRouter from "../routes/admin";
import { createAdminSessionToken } from "../services/adminWalletAuth";
import { requestWithHost } from "./requestWithHost";

const { select } = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@workspace/db", () => ({ db: { select } }));

const app = express();
app.use("/api", dashboardAccessGuard, adminRouter);
let server: ReturnType<typeof app.listen>;
let base: string;
const headers = { Host: "dashboard.test", "X-Forwarded-Proto": "https" };
const auth = "/api/admin/auth/discord";
const stats = "/api/admin/caller-performance";
let user = "invited";
let allowed = true;

beforeAll(async () => {
  vi.stubEnv("SESSION_SECRET", "fixture".repeat(6));
  vi.stubEnv("ADMIN_VAULT_ONLY", "true");
  vi.stubEnv("ADMIN_DISCORD_TEAM_ORIGIN", "https://dashboard.test");
  vi.stubEnv("DISCORD_CLIENT_ID", "app");
  vi.stubEnv("DISCORD_CLIENT_SECRET", "fixture");
  vi.stubEnv("DISCORD_BOT_TOKEN", "fixture");
  vi.stubEnv("TRADING_DATASET_EXPORT_TOKEN", "t".repeat(32));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture" });
    if (url.endsWith("/users/@me")) return Response.json({ id: user, username: "example" });
    if (url.endsWith("/applications/@me")) return Response.json({ id: "app", team: { members: [
      { membership_state: 1, user: { id: "invited" } },
      ...(allowed ? [{ membership_state: 2, user: { id: "accepted" } }] : []),
    ] } });
    throw Error("Unexpected endpoint");
  }));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No server");
  base = "http://127.0.0.1:" + address.port;
});
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("requires a team session before reading caller data", async () => {
  expect(createAdminSessionToken({ role: "owner", discordUserId: "other" })).toBeNull();
  const response = await requestWithHost(base + stats, { headers: { ...headers, Authorization: "Bearer " + "t".repeat(32) } });
  expect(response.status).toBe(401);
  expect(select).not.toHaveBeenCalled();
});

it("binds OAuth to the initiating browser, accepts only current dev team members and rechecks access", async () => {
  const start = await requestWithHost(base + auth, { headers });
  const redirect = new URL(start.headers.get("location")!);
  expect(redirect.searchParams.get("scope")).toBe("identify");
  expect(redirect.searchParams.get("redirect_uri")).toBe("https://dashboard.test" + auth + "/callback");
  const url = base + auth + "/callback?code=example&state=" + redirect.searchParams.get("state");
  const cookieHeader = start.headers.get("set-cookie")!;
  const Cookie = cookieHeader.split(";")[0]!;
  expect(Cookie).toMatch(/^__Host-scanny_oauth=[A-Za-z0-9_-]{43}$/);
  expect(cookieHeader).not.toContain(redirect.searchParams.get("state")!);
  for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=600"]) {
    expect(cookieHeader.split("; ")).toContain(flag);
  }
  expect((await requestWithHost(url, { headers })).headers.get("location")).toContain("bad_state");
  const other = await requestWithHost(base + auth, { headers });
  const otherCookie = other.headers.get("set-cookie")!.split(";")[0]!;
  const mismatch = await requestWithHost(url, { headers: { ...headers, Cookie: otherCookie } });
  expect(mismatch.headers.get("location")).toContain("bad_state");
  expect(mismatch.headers.get("set-cookie")).toContain("__Host-scanny_oauth=;");
  expect(fetch).not.toHaveBeenCalled();
  const callback = () => requestWithHost(url, { headers: { ...headers, Cookie } });
  expect((await callback()).headers.get("location")).toContain("team_required");
  user = "accepted";
  const success = await callback();
  expect(success.headers.get("location")).toContain("discord_signed_in=team");
  const session = success.headers.get("set-cookie")!.match(/scanny_admin_session=[^;,]+/)![0]!;
  const request = () => requestWithHost(base + stats, { headers: { ...headers, Cookie: session } });
  const query = { from: vi.fn().mockReturnThis(), innerJoin: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(), where: vi.fn().mockResolvedValue([]) };
  select.mockReturnValue(query);
  const result = await request();
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  expect(await result.json()).toMatchObject({ callers: [] });
  allowed = false;
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  expect((await request()).status).toBe(403);
});
