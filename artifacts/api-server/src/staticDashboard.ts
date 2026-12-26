import express, { type Express } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { staticDashboardRateLimit } from "./lib/rateLimits";

// Source lives at artifacts/api-server/src/ and the esbuild bundle at
// artifacts/api-server/dist/index.mjs. Both are two directories below
// artifacts/, so this relative path hits artifacts/scanner-dashboard/dist
// in vitest and in the Railway process.
export function dashboardDistFromModuleUrl(moduleUrl: string): string {
  return path.resolve(
    path.dirname(fileURLToPath(moduleUrl)),
    "../../scanner-dashboard/dist",
  );
}

const assetExtension = /\.[a-z0-9]+$/i;

export function mountStaticDashboard(
  app: Express,
  distDir: string = dashboardDistFromModuleUrl(import.meta.url),
): void {
  const root = path.resolve(distDir);
  const indexFile = path.join(root, "index.html");

  app.use(
    express.static(root, {
      index: false,
      fallthrough: true,
      redirect: false,
      dotfiles: "ignore",
      setHeaders(res, filePath) {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader(
          "Cache-Control",
          path.extname(filePath) === ".html" ? "no-cache" : "public, max-age=3600",
        );
      },
    }),
  );

  app.use(staticDashboardRateLimit, (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      next();
      return;
    }
    // /api is mounted first. Never rewrite an API miss into dashboard HTML.
    if (req.path === "/api" || req.path.startsWith("/api/")) {
      next();
      return;
    }
    if (assetExtension.test(req.path)) {
      res.status(404).type("text/plain").set("Cache-Control", "no-store").send("Not found");
      return;
    }
    if (!existsSync(indexFile)) {
      next();
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-cache");
    if (req.method === "HEAD") {
      res.type("html").status(200).end();
      return;
    }
    res.sendFile(indexFile);
  });
}
