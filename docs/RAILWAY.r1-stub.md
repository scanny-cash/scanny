# R1 stub for R6

Not the operator runbook. R6 writes `docs/RAILWAY.md`.

## Start

One Railway service, Dockerfile at the repo root (glibc `node:24-bookworm-slim`).

```
node artifacts/api-server/dist/index.mjs
```

The image sets `NODE_ENV=production`. Railway must set `PORT` to the container listen port (`targetPort` for both the dashboard hostname and `scannycards.fun`). The process refuses to boot without `PORT`.

`serve.mjs` stays the local/static preview server. Production does not use it.

## Env

Required:

- `DATABASE_URL`
- `SESSION_SECRET` (at least 32 characters)
- `ADMIN_WALLET_ALLOWLIST`
- `PORT` (injected by Railway)

Optional:

- `DISCORD_BOT_TOKEN` (bot stays offline when absent)
- `TELEGRAM_BOT_TOKEN` (bot stays offline when absent)
- `SOLANA_RPC_URL` (defaults to public mainnet-beta)
- `SOLANA_TRACKER_API_KEY` (scan alerts skip tracker metrics when absent)

Bots and the treasury watcher start only when `NODE_ENV=production`. Do not run a second production process with the same bot tokens.

## Hosts

The API process serves `artifacts/scanner-dashboard/dist` after `/api`, with an SPA fallback to `index.html`. `cardDomainGuard` still returns 404 for dashboard HTML, assets, and non-share APIs on `scannycards.fun` and `www.scannycards.fun`. Public card routes stay `GET`/`HEAD` `/api/share/{pnl|earnings}/{token}`.

## Natives

Current `pnpm-workspace.yaml` overrides strip non-linux-x64 binaries (including linux-arm64 and linux-x64-musl) for esbuild, lightningcss, tailwind oxide, and rollup. They do not negate `@img/sharp-linux-x64`, `@img/sharp-libvips-linux-x64`, or `@resvg/resvg-js-linux-x64-gnu`. The image is `linux/amd64` glibc, so those optional packages are the ones pnpm selects. Do not switch the base image to Alpine or arm64 without replacing those overrides.
