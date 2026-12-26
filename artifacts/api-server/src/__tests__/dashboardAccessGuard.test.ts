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
  it("accepts a valid session and rejects a tampered session", async () => {
    vi.stubEnv("SESSION_SECRET", "test-dashboard-guard-secret-at-least-32-characters");
    vi.stubEnv("ADMIN_WALLET_ALLOWLIST", approvedWallet);
    const token = createAdminSessionToken(approvedWallet)!;
    const headers = { Cookie: `${ADMIN_SESSION_COOKIE}=${token}` };
    expect((await fetch(base + "/calls", { headers })).status).toBe(200);
    expect((await fetch(base + "/calls", { headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${token}broken` } })).status).toBe(401);
    vi.stubEnv("ADMIN_WALLET_ALLOWLIST", "");
    expect((await fetch(base + "/calls", { headers })).status).toBe(200);
  });
  it("rejects expired sessions", async () => {
    vi.stubEnv("SESSION_SECRET", "test-dashboard-guard-secret-at-least-32-characters");
    vi.stubEnv("ADMIN_WALLET_ALLOWLIST", approvedWallet);
    const token = createAdminSessionToken(approvedWallet, Date.now() - 24 * 60 * 60_000)!;
    expect((await fetch(base + "/overview", { headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${token}` } })).status).toBe(401);
  });
  it("restricts recipient resolution to its own exact GET scope", async () => {
    const path = "/admin/trading/reward-recipient";
    vi.stubEnv("REWARD_RECIPIENT_TOKEN", "recipient-test-token-long-enough-to-be-valid");
    vi.stubEnv("TRADING_DATASET_EXPORT_TOKEN", "dataset-test-token-long-enough-to-be-valid");
    const headers = { Authorization: "Bearer " + process.env["REWARD_RECIPIENT_TOKEN"] };
    expect((await fetch(base + path, { headers })).status).toBe(200);
    for (const other of [path + "/extra", "/admin/trading/dataset", "/admin/operations"])
      expect((await fetch(base + other, { headers })).status).toBe(401);
    expect((await fetch(base + path, { method: "POST", headers })).status).toBe(401);
    expect((await fetch(base + path, { headers: {
      Authorization: "Bearer " + process.env["TRADING_DATASET_EXPORT_TOKEN"],
    } })).status).toBe(401);
  });
  it("allows the dataset bearer only on the exact machine export route", async () => {
    vi.stubEnv("TRADING_DATASET_EXPORT_TOKEN", "test-dataset-export-token-at-least-32-characters");
    const headers = { Authorization: "Bearer test-dataset-export-token-at-least-32-characters" };
    expect((await fetch(base + "/admin/trading/dataset", { headers })).status).toBe(200);
    expect((await fetch(base + "/admin/trading/exit-quotes", { headers })).status).toBe(200);
    expect((await fetch(base + "/admin/trading/reward-positions", { headers })).status).toBe(200);
    expect((await fetch(base + "/admin/trading/desk-context?callerIds=4", { headers })).status).toBe(200);
    expect((await fetch(base + "/admin/trading/desk-context", { headers, method: "POST" })).status).toBe(401);
    for (const path of ["/admin/trading/desk-context/extra", "/admin/operations", "/admin/trading/dataset/extra", "/admin/trading/exit-quotes/extra", "/admin/trading/reward-positions/extra"]) {
      expect((await fetch(base + path, { headers })).status).toBe(401);
    }
    expect((await fetch(base + "/admin/trading/dataset", {
      headers: { Authorization: "Bearer wrong-dataset-token" },
    })).status).toBe(401);
    expect((await fetch(base + "/admin/trading/dataset", { method: "POST", headers })).status).toBe(401);
  });
  it.each([
    ["/healthz", "GET"],
    ["/vault/meter", "GET"],
    ["/vault/meter", "HEAD"],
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
