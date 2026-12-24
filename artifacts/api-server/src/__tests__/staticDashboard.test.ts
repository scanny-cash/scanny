import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cardDomainGuard } from "../lib/cardDomainGuard";
import { dashboardDistFromModuleUrl, mountStaticDashboard } from "../staticDashboard";
import { requestWithHost as fetch } from "./requestWithHost";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const dist = mkdtempSync(path.join(tmpdir(), "scanny-dashboard-"));

const app = express();
// Same order as app.ts: card-domain deny, then /api, then the SPA.
app.use(cardDomainGuard);
app.use("/api", (req, res, next) => {
  if ((req.method === "GET" || req.method === "HEAD") && req.path === "/share/pnl/abc.def") {
    res.status(200).type("text/plain").send("share");
    return;
  }
  next();
});
mountStaticDashboard(app, dist);

let server: ReturnType<typeof app.listen>;
let base: string;

beforeAll(async () => {
  mkdirSync(path.join(dist, "assets"), { recursive: true });
  writeFileSync(
    path.join(dist, "index.html"),
    '<!doctype html><div id="root">scanny-dashboard</div>',
  );
  writeFileSync(path.join(dist, "assets", "app.js"), "console.log('scanny-asset');");
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  rmSync(dist, { recursive: true, force: true });
});

describe("dashboard dist path", () => {
  it("points at artifacts/scanner-dashboard/dist from source and from the bundle", () => {
    const expected = path.join(repoRoot, "artifacts/scanner-dashboard/dist");
    const source = pathToFileURL(
      path.join(repoRoot, "artifacts/api-server/src/staticDashboard.ts"),
    ).href;
    const bundle = pathToFileURL(
      path.join(repoRoot, "artifacts/api-server/dist/index.mjs"),
    ).href;
    expect(dashboardDistFromModuleUrl(source)).toBe(expected);
    expect(dashboardDistFromModuleUrl(bundle)).toBe(expected);
  });
});

describe("static dashboard mount", () => {
  it("serves the SPA and built assets on a non-card host", async () => {
    const home = await fetch(base + "/", { headers: { Host: "admin.example" } });
    expect(home.status).toBe(200);
    expect(home.headers.get("content-type")).toContain("text/html");
    expect(await home.text()).toContain('<div id="root">scanny-dashboard</div>');

    const route = await fetch(base + "/admin", { headers: { Host: "admin.example" } });
    expect(route.status).toBe(200);
    expect(await route.text()).toContain("scanny-dashboard");

    const asset = await fetch(base + "/assets/app.js", { headers: { Host: "admin.example" } });
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain("javascript");
    expect(await asset.text()).toContain("scanny-asset");

    const missing = await fetch(base + "/assets/missing.js", { headers: { Host: "admin.example" } });
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("Not found");
  });

  it("keeps card-domain non-share paths at 404, including HTML and assets", async () => {
    const cardHeaders: Record<string, string>[] = [
      { Host: "scannycards.fun" },
      { Host: "www.scannycards.fun" },
      { Host: "internal.proxy", "X-Forwarded-Host": "scannycards.fun" },
    ];
    for (const target of ["/", "/admin", "/assets/app.js", "/index.html"]) {
      for (const headers of cardHeaders) {
        const result = await fetch(base + target, { headers });
        expect(result.status).toBe(404);
        expect(await result.text()).toBe("Not found");
      }
    }
  });

  it("still allows the public card share route on the card host", async () => {
    const result = await fetch(base + "/api/share/pnl/abc.def", {
      headers: { Host: "scannycards.fun" },
    });
    expect(result.status).toBe(200);
    expect(await result.text()).toBe("share");
  });
});
