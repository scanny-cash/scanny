# Scanny Solana Caller Feed

A Solana Discord and Telegram scanner bot with a live caller feed, caller performance analytics, an all-time 10-call / 60% eligibility gate where a hit requires a 1.5x market-cap peak from entry, manual certification review, monetization welcome cards, private payout-wallet instructions, and manual payment-card delivery. The app does not execute buys or use simulated vault accounting. Caller rewards are paid by hand unless automated rewards are switched on (`docs/AUTOMATED_PAYOUTS.md`); that feature is off by default.

## User-facing copy

- Use Scanny as the sole product name across bot commands, embeds, dashboard copy, and documentation. Do not attribute the experience to other bots.

## Manual monetization exceptions

- Admins can explicitly monetize any existing non-monetized caller profile by exception, bypassing the automated thresholds for that caller in that group only. This does not change anyone else's qualification rules.
- Require confirmation, record the approving admin wallet and optional reason in the audit trail, and use the normal private welcome/public announcement delivery.

## Card sharing domain

- `scannycards.fun` (including `www`) is reserved for public PnL and earnings card previews and PNGs only. Never serve dashboard HTML, frontend assets, or unrelated APIs on that host.
- Production is one Railway service. See `docs/RAILWAY.md`. The API process serves the dashboard after `/api` and still 404s dashboard HTML, assets, and non-share APIs on the card host. `serve.mjs` is the local preview server only. The API allows only GET/HEAD signed PnL and earnings share routes on this domain.
- Both PnL and earnings share URLs use `https://scannycards.fun`, never the admin app origin.
- The owner chose public-link previews for both card types. X drafts include a card link, not a native uploaded photo; X controls preview rendering.
- Bot share buttons use short, random-capability `/api/share/{pnl|earnings}/{token}/x` redirects stored in the database so Discord's 512-character button URL limit cannot break card delivery. Redirects allow only X's draft endpoint and never point to the admin site.
- The entire dashboard is gated by a connected, server-verified allowlisted admin wallet. All API routes require the admin session except health checks, the exact wallet-auth bootstrap routes, and signed card previews. Keep the public sign-in shell available; never treat a secret URL or wallet connection alone as authorization.

## Run & Operate

- Production: `docs/RAILWAY.md`. One linux/amd64 image, start command `node artifacts/api-server/dist/index.mjs`, image `NODE_ENV=production`, listen on Railway `PORT`. Dashboard host and `scannycards.fun` (including `www`) point at that same service with `targetPort` equal to `PORT`.
- Live Discord/Telegram consumers and the treasury watcher start only with `NODE_ENV=production`. Development serves the preview API without consuming live messages or watching payments, even when live credentials are present. Never run a second production-mode process using the same bot credentials.

- `pnpm --filter @workspace/api-server run dev` — API server & Discord bot (port 8080)
- `pnpm --filter @workspace/scanner-dashboard run dev` — Web dashboard (Vite React)
- `pnpm --filter @workspace/api-server exec vitest run` — Automated scanner, certification, wallet, and manual payment-card tests
- `pnpm --filter @workspace/db run push` — Push Drizzle PostgreSQL schema. On Railway, run it inside the service network (`docs/RAILWAY.md`). Do not use `push-force` to drop legacy vault tables.
- `pnpm --filter @workspace/api-server exec vitest run src/__tests__/solanaTransfer.test.ts src/__tests__/rewardPayoutPolicy.test.ts src/__tests__/rewardPayoutEngine.test.ts` — Automated reward tests (no database or network needed)
- Required env: `DATABASE_URL` — PostgreSQL connection string; `SESSION_SECRET` — signs admin sessions (minimum 32 characters); `ADMIN_WALLET_ALLOWLIST` — comma-separated Solana public wallet addresses permitted to sign in; `PORT` — the process exits if this is unset (Railway must set it; use it as `targetPort`)
- Optional env: `DISCORD_BOT_TOKEN` and `TELEGRAM_BOT_TOKEN` — Connect the bots to their live channels; bots are offline when their token is absent. `SOLANA_RPC_URL` — Custom Solana RPC endpoint (defaults to public mainnet-beta RPC); `WEBACY_API_KEY` — Webacy / dd.xyz trading-lite metrics (holders, snipers, bundlers, dev %). `SOLANA_TRACKER_API_KEY` is unused for scans (optional for PnL chart history only). Card previews use the dedicated domain, not `SCANNY_PUBLIC_URL`.

## Where things live

- `lib/db/src/schema/index.ts` — PostgreSQL tables for callers, scans, calls, theses, certification, legacy vault accounting, and idempotent treasury-payment notifications. Legacy vault tables remain unused; no destructive schema drop was applied.
- `artifacts/api-server/src/services/solanaScanner.ts` — Live Solana scanner (DexScreener, RugCheck, Solana RPC, Solana Tracker) and Discord embed builder
- `artifacts/api-server/src/services/certificationEngine.ts` — all-time 10-call / ≥60% hit-rate gate; each hit requires a ≥1.5x market-cap peak from entry
- `artifacts/api-server/src/services/monetizationCard.ts` and `certificationNotifications.ts` — monetization welcome card and private Discord/Telegram delivery after admin approval
- `artifacts/api-server/src/services/treasuryPaymentWatcher.ts` — finalized treasury SOL/USDC/USDT transfer monitoring, payout-wallet matching, and retry-safe private earnings-card delivery
- `artifacts/api-server/src/services/rewardPayoutService.ts`, `rewardPayoutEngine.ts`, `rewardPayoutPolicy.ts`, and `solanaTransfer.ts` — optional automated caller rewards: accrual from closed trading positions, send limits and holds, crash-safe SOL transfers, and chain reconciliation. Off unless `REWARD_PAYOUTS_MODE` is set; see `docs/AUTOMATED_PAYOUTS.md`
- `artifacts/api-server/src/services/discordBot.ts` — Live `discord.js` bot commands (`/scan`, `/pnl`, `/status`, `/wallet`, `/treasury`, `/help`, `/commands`), auto-CA detection, thesis submission buttons, and private payout-wallet replies; scans create caller events and can be removed by their author within 15 seconds
- `artifacts/api-server/src/routes/admin.ts` — One-time Solana sign-in challenges, caller review data, scan snapshots, and certification history
- `artifacts/api-server/src/services/adminWalletAuth.ts` — allowlisted wallet verification, origin checks, and HttpOnly admin sessions
- `artifacts/api-server/src/routes/scanner.ts` — Express 5 REST API for the live callout feed, overview, caller leaderboard, protected caller review and certification, and manual payment-card delivery
- `artifacts/scanner-dashboard/src/AdminPanel.tsx` — Wallet-gated Caller Admin panel for eligibility review, call history, scan risk, manual payment cards, and certification audit records
- `artifacts/scanner-dashboard/` — Previewable React + Tailwind caller feed, leaderboard, and admin dashboard
