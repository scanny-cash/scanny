# Solana Memecoin Scanner & Vault Terminal

A Solana memecoin Discord scanner bot and web terminal with caller hit-rate analytics, an all-time 10-call / 60% net-positive eligibility gate with manual admin review, monetization welcome cards and private payout-wallet instructions on approval, one simulated Solana trading vault, a 25% realized net-profit caller payout ledger, and a single Pump.fun fee-collector allocation.

## User-facing copy

- Use Scanny as the sole product name across bot commands, embeds, dashboard copy, and documentation. Do not attribute the experience to other bots.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — API server & Discord bot (port 8080)
- `pnpm --filter @workspace/scanner-dashboard run dev` — Web dashboard (Vite React)
- `pnpm --filter @workspace/api-server exec vitest run` — Automated scanner, certification, fee-split, and payout accounting tests
- `pnpm --filter @workspace/db run push-force` — Push Drizzle PostgreSQL schema
- Required env: `DATABASE_URL` — PostgreSQL connection string; `SESSION_SECRET` — signs admin sessions (minimum 32 characters); `ADMIN_WALLET_ALLOWLIST` — comma-separated Solana public wallet addresses permitted to sign in
- Optional env: `DISCORD_BOT_TOKEN` — Connects the bot to a live Discord server (without it, commands run via the API and Dashboard Discord Simulator); `SOLANA_RPC_URL` — Custom Solana RPC endpoint (defaults to public mainnet-beta RPC); `SOLANA_TRACKER_API_KEY` — Adds holder-age, wallet-risk, and Pump.fun curve metrics to scan alerts (free tier: 2,500 requests/month, approximately 1,250 uncached full scans)

## Where things live

- `lib/db/src/schema/index.ts` — PostgreSQL tables (`callers`, `caller_group_profiles`, `token_scans`, `calls`, `call_theses`, `vaults`, `treasury_config`, `fee_splits`, `vault_positions`, `caller_payouts`, `certification_audit_log`) with group-scoped indexes (`guild_id`) isolating calls, scans, eligibility, payouts, and PnL attribution per server/group
- `artifacts/api-server/src/services/solanaScanner.ts` — Live Solana scanner (DexScreener, RugCheck, Solana RPC, Solana Tracker) and Discord embed builder
- `artifacts/api-server/src/services/certificationEngine.ts` — all-time 10-call / ≥60% net-positive hit-rate gate, leaderboards, and manual admin approval
- `artifacts/api-server/src/services/monetizationCard.ts` and `certificationNotifications.ts` — monetization welcome card and private Discord/Telegram delivery after admin approval
- `artifacts/api-server/src/services/treasuryVaultEngine.ts` — Integer-lamport single-vault fee allocation, simulated trading, and 25% realized net-profit caller payout ledger
- `artifacts/api-server/src/services/discordBot.ts` — `discord.js` bot (`/scan`, `/call`, `/pnl`, `/status`, `/lb`, `/earners`, `/profile`, `/wallet`, `/vaults`, `/treasury`, `/help`, `/commands`, plus auto-CA detection, thesis submission buttons, and private payout-wallet replies); scans and calls count as caller events and can be dismissed by their author within 30 seconds; mint-specific PnL uses the first available caller, auto-CA, or scan attribution
- `artifacts/api-server/src/routes/admin.ts` — one-time Solana sign-in challenges, private caller review data, payouts, scan snapshots, and certification history
- `artifacts/api-server/src/services/adminWalletAuth.ts` — allowlisted wallet verification, origin checks, and HttpOnly admin sessions
- `artifacts/api-server/src/routes/scanner.ts` — Express 5 REST API routes (`/api/overview`, `/api/scanner/scan`, `/api/scanner/scans/:scanId/dismiss`, `/api/discord/simulate`, `/api/callers/leaderboard`, protected `/api/callers/:id` and `/api/callers/:id/certify`, `/api/vaults`, `/api/vaults/positions/:id/close`, `/api/treasury`, `/api/treasury/fee-split`)
- `artifacts/scanner-dashboard/src/AdminPanel.tsx` — wallet-gated Caller Admin panel for eligibility review, call history, scan risk, payouts, and certification audit records
- `artifacts/scanner-dashboard/` — Previewable React + Tailwind web terminal
