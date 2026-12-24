# Railway production image: one process for the API, Discord/Telegram bots,
# treasury watcher, and the Vite dashboard.
#
# Start command (image CMD, also the Railway start command for R6):
#   node artifacts/api-server/dist/index.mjs
#
# Railway injects PORT. The process listens on PORT and exits if it is missing.
# NODE_ENV=production is set below so live bots and the treasury watcher start.
# Do not run a second production process with the same bot tokens.
#
# Required env:
#   DATABASE_URL
#   SESSION_SECRET          (>= 32 characters)
#   ADMIN_WALLET_ALLOWLIST
# Optional env:
#   DISCORD_BOT_TOKEN
#   TELEGRAM_BOT_TOKEN
#   SOLANA_RPC_URL
#   SOLANA_TRACKER_API_KEY
#
# Base image is glibc linux/amd64 (bookworm), not Alpine and not arm64.
# pnpm-workspace.yaml overrides strip non-linux-x64 binaries, including
# linux-arm64 and linux-x64-musl builds of esbuild, rollup, lightningcss,
# and tailwind oxide. The dashboard build only resolves on linux-x64 glibc.
# Those overrides do not negate @img/sharp-linux-x64,
# @img/sharp-libvips-linux-x64, or @resvg/resvg-js-linux-x64-gnu; pnpm
# installs them here because the install runs on linux/amd64.
FROM --platform=linux/amd64 node:24-bookworm-slim

RUN npm install -g pnpm@10.23.0

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json ./
COPY artifacts ./artifacts
COPY lib ./lib
COPY scripts ./scripts
COPY shared ./shared

RUN pnpm install --frozen-lockfile \
  && pnpm run typecheck:libs \
  && pnpm --filter @workspace/scanner-dashboard run build \
  && pnpm --filter @workspace/api-server run build

ENV NODE_ENV=production

CMD ["node", "artifacts/api-server/dist/index.mjs"]
