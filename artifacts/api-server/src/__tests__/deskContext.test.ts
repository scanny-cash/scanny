import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cardDomainGuard } from "../lib/cardDomainGuard";
import { dashboardAccessGuard } from "../lib/dashboardAccessGuard";
import tradingDatasetRouter from "../routes/tradingDataset";
import { requestWithHost } from "./requestWithHost";

const { select } = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@workspace/db", () => ({ db: { select } }));

const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const wallet = "5oNDL3swdJJF1g9DzJiZ4ynHXgszjAEpUkxVYejchzrY";
const token = "fixture".repeat(6);
const headers = { Authorization: "Bearer " + token };
const app = express();
app.use(cardDomainGuard);
app.use("/api", dashboardAccessGuard, tradingDatasetRouter);
let server: ReturnType<typeof app.listen>;
let url: string;
beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing test address");
  url = `http://127.0.0.1:${addr.port}/api/admin/trading/desk-context`;
});
beforeEach(() => {
  vi.stubEnv("TRADING_DATASET_EXPORT_TOKEN", token);
  vi.stubEnv("SMART_MONEY_WALLET_ADDRESSES", "");
  select.mockReset();
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
});

function fixtureRows(data: unknown[]) {
  const query = { from: vi.fn().mockReturnThis(), where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue(data) };
  select.mockReturnValueOnce(query);
  return query;
}

describe("private desk context", () => {
  it("rejects anonymous, wrong bearer and card-host requests before querying", async () => {
    const path = url + "?callerIds=1";
    expect((await fetch(path)).status).toBe(401);
    expect((await fetch(path, { headers: { Authorization: "Bearer " + "x".repeat(40) } })).status).toBe(401);
    expect((await requestWithHost(path, { headers: { ...headers, Host: "scannycards.fun" } })).status).toBe(404);
    expect(select).not.toHaveBeenCalled();
  });

  it("rejects invalid IDs, repeated parameters, oversized queries and invalid mints", async () => {
    for (const query of ["", "callerIds=", "callerIds=0", "callerIds=1e2", "callerIds=2,",
      "callerIds=2147483648", "callerIds=1&callerIds=2", "callerIds=" + Array(101).fill(1).join(","),
      "mint=" + "Z".repeat(32), "mint=" + mint + "&mint=" + mint, "mint=bad&callerIds=1"]) {
      expect((await fetch(url + "?" + query, { headers })).status).toBe(400);
    }
    expect(select).not.toHaveBeenCalled();
  });

  it("returns bounded public names and chronological markers without any identifying wallet fields", async () => {
    vi.stubEnv("SMART_MONEY_WALLET_ADDRESSES", wallet);
    const users = fixtureRows([
      { callerId: 1, username: "public_name", discordName: "Name", payoutWallet: wallet },
      { callerId: 2, username: "telegram_1234", discordName: null },
      { callerId: 3, username: "", discordName: "Display" },
    ]);
    const swaps = fixtureRows([
      { blockTime: new Date(123_999), side: "sell", walletAddress: wallet },
      { blockTime: new Date(30_000), side: "buy", transactionSignature: "private" },
    ]);
    const res = await fetch(url + "?callerIds=1,2,3&mint=" + mint, { headers });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({
      callers: [{ callerId: 1, name: "public_name" }, { callerId: 3, name: "Display" }],
      walletEvents: [{ at: 30, side: "buy" }, { at: 123, side: "sell" }], walletTracking: true,
    });
    expect(users.limit).toHaveBeenCalledWith(100);
    expect(swaps.limit).toHaveBeenCalledWith(500);
    expect(Object.keys(select.mock.calls[1]![0])).toEqual(["blockTime", "side"]);
  });

  it("does not present unconfigured tracking as a measured absence of trades", async () => {
    const res = await fetch(url + "?mint=" + mint, { headers });
    expect(await res.json()).toEqual({ callers: [], walletEvents: [], walletTracking: false });
    expect(select).not.toHaveBeenCalled();
  });

  it("does not expose provider details on database errors", async () => {
    select.mockImplementationOnce(() => { throw new Error("private details"); });
    const res = await fetch(url + "?callerIds=1", { headers });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Desk context unavailable" });
  });
});
