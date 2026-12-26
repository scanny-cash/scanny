import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isCardDomain } from "../../shared/cardDomainPolicy.mjs";

const root = resolve(fileURLToPath(new URL("./dist/", import.meta.url)));
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

export const server = createServer(async (req, res) => {
  const deny = (status = 404) => {
    res.writeHead(status, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end("Not found");
  };
  // The platform sends /api to the API service. This service must never
  // serve the dashboard or its assets on the public card domain.
  if (isCardDomain(req.headers.host, req.headers["x-forwarded-host"])) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    deny();
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    deny(405);
    return;
  }
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    let file = resolve(root, `.${pathname}`);
    if (file !== root && !file.startsWith(root + sep)) {
      deny();
      return;
    }
    let body;
    try {
      body = await readFile(file);
    } catch (err) {
      const code = err && typeof err === "object" ? err.code : undefined;
      if (code === "ENOENT" && extname(pathname)) {
        deny();
        return;
      }
      if (code !== "EISDIR" && code !== "ENOENT") {
        deny();
        return;
      }
      file = resolve(root, "index.html");
      body = await readFile(file);
    }
    res.writeHead(200, {
      "Content-Type": mimeTypes[extname(file)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": extname(file) === ".html" ? "no-cache" : "public, max-age=3600",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    deny();
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(Number(process.env.PORT || 18428), "0.0.0.0");
}
