import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { dashboardAccessGuard } from "../lib/dashboardAccessGuard";
import { ADMIN_SESSION_COOKIE, createAdminSessionToken } from "../services/adminWalletAuth";

const approvedWallet = "11111111111111111111111111111111";
const app = express();
app.use(dashboardAccessGuard);
app.use((_req, res) => { res.json({ allowed: true }); });
let server: ReturnType<typeof app.listen>;
let base: string;
beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  base = `http://127.0.0.1:${address.port}`;
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => err ? reject(err) : resolve()),
  );
});

describe("site-wide admin authorization", () => {
  it.each(["/overview", "/scanner/scans", "/callers/leaderboard", "/calls",
    "/admin/callers", "/admin/recommendations", "/admin/operations", "/new-private-route"])(
    "rejects anonymous access to %s", async (path) => {
      const res = await fetch(base + path);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.json()).toEqual({ error: "Admin wallet authentication required" });
    },
  );
  it("accepts only a valid session belonging to a currently approved wallet", async () => {
    vi.stubEnv("SESSION_SECRET", "test-dashboard-guard-secret-at-least-32-characters");
    vi.stubEnv("ADMIN_WALLET_ALLOWLIST", approvedWallet);
    const token = createAdminSessionToken(approvedWallet)!;
    const headers = { Cookie: `${ADMIN_SESSION_COOKIE}=${token}` };
    expect((await fetch(base + "/calls", { headers })).status).toBe(200);
    expect((await fetch(base + "/calls", { headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${token}broken` } })).status).toBe(401);
    vi.stubEnv("ADMIN_WALLET_ALLOWLIST", "");
    expect((await fetch(base + "/calls", { headers })).status).toBe(401);
  });
  it("rejects expired sessions", async () => {
    vi.stubEnv("SESSION_SECRET", "test-dashboard-guard-secret-at-least-32-characters");
    vi.stubEnv("ADMIN_WALLET_ALLOWLIST", approvedWallet);
    const token = createAdminSessionToken(approvedWallet, Date.now() - 24 * 60 * 60_000)!;
    expect((await fetch(base + "/overview", { headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${token}` } })).status).toBe(401);
  });
  it.each([
    ["/healthz", "GET"],
    ["/admin/auth/session", "GET"],
    ["/admin/auth/challenge", "POST"],
    ["/admin/auth/verify", "POST"],
    ["/admin/auth/logout", "POST"],
    ["/share/pnl/abc.def", "GET"],
    ["/share/pnl/abc.def/image.png", "HEAD"],
    ["/share/earnings/abc.def", "GET"],
    ["/share/pnl/abc.def/x", "GET"],
    ["/share/earnings/abc.def/x", "HEAD"],
  ])("preserves the public bootstrap or card handler %s", async (path, method) => {
    expect((await fetch(base + path, { method })).status).toBe(200);
  });
  it.each(["/admin/auth/challenge/extra", "/share/pnl/abc.def/extra", "/admin/auth/unknown"])(
    "does not expose nested or unknown routes %s", async (path) => {
      expect((await fetch(base + path)).status).toBe(401);
    },
  );
});
