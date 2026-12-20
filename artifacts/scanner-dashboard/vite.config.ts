import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { isCardDomain } from "../../shared/cardDomainPolicy.mjs";

const port = Number(process.env.PORT || 5173);
const basePath = process.env.BASE_PATH || "/";

export default defineConfig({
  base: basePath,
  plugins: [
    {
      name: "card-domain-isolation",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (isCardDomain(req.headers.host, typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"] : undefined)) {
            res.statusCode = 404;
            res.setHeader("Content-Type", "text/plain");
            res.end("Not found");
            return;
          }
          next();
        });
      },
    },
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
  },
  server: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8080",
        changeOrigin: true,
      },
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
