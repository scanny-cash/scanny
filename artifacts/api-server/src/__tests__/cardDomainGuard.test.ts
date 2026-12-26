import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cardDomainGuard } from "../lib/cardDomainGuard";
import { requestWithHost as fetch } from "./requestWithHost";

const app = express();
app.use(cardDomainGuard);
app.use((_req, res) => { res.send("allowed"); });
let server: ReturnType<typeof app.listen>;
let base: string;
beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()),
  );
});

describe("card-only domain", () => {
  it.each(["/", "/admin", "/assets/app.js", "/api/overview", "/api/admin/auth/session",
    "/api/calls", "/api/admin/trading/dataset", "/api/admin/trading/exit-quotes", "/api/admin/trading/reward-positions", "/api/admin/trading/reward-recipient", "/api/admin/trading/desk-context", "/api/share/earnings/abc.def/extra", "/api/share/pnl/abc.def/extra",
    "/api/share/pnl/abc.def%2fimage.png"])("blocks %s", async (path) => {
    const result = await fetch(base + path, { headers: { Host: "scannycards.fun" } });
    expect(result.status).toBe(404);
    expect(await result.text()).toBe("Not found");
  });
  it.each(["/api/share/pnl/abc.def", "/api/share/pnl/abc.def/image.png",
    "/api/share/earnings/abc.def", "/api/share/earnings/abc.def/image.png",
    "/api/share/pnl/abc.def/x", "/api/share/earnings/abc.def/x"])(
    "allows only GET/HEAD card routes: %s", async (path) => {
      for (const method of ["GET", "HEAD"]) {
        const result = await fetch(base + path, { method, headers: { Host: "SCANNYCARDS.FUN:443" } });
        expect(result.status).toBe(200);
        expect(result.headers.get("x-robots-tag")).toContain("noindex");
      }
      const write = await fetch(base + path, { method: "POST", headers: { Host: "scannycards.fun" } });
      expect(write.status).toBe(404);
    },
  );
  it("cannot override the card domain using a conflicting forwarded host", async () => {
    for (const headers of [
      { Host: "scannycards.fun", "X-Forwarded-Host": "admin.example" },
      { Host: "internal.proxy", "X-Forwarded-Host": "scannycards.fun" },
      { Host: "internal.proxy", "X-Forwarded-Host": "admin.example, www.scannycards.fun" },
    ]) {
      expect((await fetch(base + "/api/calls", { headers })).status).toBe(404);
    }
  });
  it("does not change routes on the original domain", async () => {
    const result = await fetch(base + "/api/overview", { headers: { Host: "admin.example" } });
    expect(result.status).toBe(200);
  });
});
