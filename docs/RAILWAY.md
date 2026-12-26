# Scanny on Railway

One linux/amd64 service runs the API, the dashboard, the Discord and Telegram bots, and the treasury watcher. Product rules stay in `replit.md`: the only public name is Scanny, `scannycards.fun` is cards only, the dashboard admits verified Discord developer team members with a vault-wallet fallback, and nothing in this app executes buys or publishes caller-buying copy.

This file is the operator runbook. It does not change DNS. Cutover commands below were not run.

Checked 2026-12-22 against project `scanny` (`411bdb77-88bf-4374-bf43-7fd2c9c42825`), environment `production` (`f3d7dcf8-f425-4341-8e1a-67a98962ed25`):

| Resource | State |
| --- | --- |
| Service `api` (`5dfae435-eb41-440e-8741-9cccc750676f`) | No source, no deployment, no domains, no app env vars. This is the service to deploy. It is not GitHub-backed, so a git push does not deploy it. |
| Database `Postgres` | Online. Image `ghcr.io/railwayapp-templates/postgres-ssl:18`. Private host `postgres.railway.internal:5432`, database `railway`. Use this one. |
| Database `Postgres-DVYy` | Offline, no deployment. Do not point `DATABASE_URL` at it. |

## Start command

The repo-root Dockerfile (glibc `node:24-bookworm-slim`, `--platform=linux/amd64`) is the image. Its CMD, and the Railway start command, is:

```
node artifacts/api-server/dist/index.mjs
```

The image sets `NODE_ENV=production` after `pnpm install`, so live bots and the treasury watcher start. `serve.mjs` is only the local preview server. Do not run a second production process with the same bot tokens.

Do not switch the base image to Alpine or arm64. The pnpm overrides strip non-linux-x64 binaries (including linux-arm64 and linux-x64-musl). They do not strip `@img/sharp-linux-x64`, `@img/sharp-libvips-linux-x64`, or `@resvg/resvg-js-linux-x64-gnu`, which this image needs for card PNGs.

Deploy only from a checkout that contains that Dockerfile. This docs change does not add it. From that checkout, linked to `scanny` / `api`:

```
railway up -c --service api --environment production
```

Use `-c`, not `--detach`. `--detach` can report success on a stale `COPY` layer. After the build, confirm `railway logs --service api` shows `"msg":"Server listening"` from this image.

## Environment

Set these on `api` before the first boot (`--skip-deploys` until the image is ready). A Railway variable overrides the image ENV, so do not set `NODE_ENV=development` here or the bots and watcher stay off.

### Required

| Variable | Value |
| --- | --- |
| `PORT` | Listen port. `railway variable list` on the empty `api` service has no `PORT`. Set it explicitly to the same integer you pass as `--port` / `targetPort`. `8080` matches the local API port. The process exits if `PORT` is missing or not a positive number (`PORT environment variable is required but was not provided.`). |
| `DATABASE_URL` | Postgres URL for service `Postgres`. Reference: `${{Postgres.DATABASE_URL}}`. The host is `postgres.railway.internal`, which only resolves inside Railway. |
| `SESSION_SECRET` | At least 32 characters. Shorter: the server still listens, but `POST /api/admin/auth/challenge` returns 503 `Admin sessions are not configured`. `openssl rand -hex 32` is enough. Do not commit it. |
| `ADMIN_WALLET_ALLOWLIST` | Comma-separated Solana public keys allowed to sign in. Any other wallet gets 403. An empty list means nobody can sign in. |

```
railway variable set PORT=8080 --service api --skip-deploys
railway variable set 'DATABASE_URL=${{Postgres.DATABASE_URL}}' --service api --skip-deploys
railway variable set SESSION_SECRET --stdin --service api --skip-deploys
railway variable set ADMIN_WALLET_ALLOWLIST --stdin --service api --skip-deploys
```

Pipe secret values into `--stdin`. Do not pass them on the command line if the shell records history.

A `${{Postgres.DATABASE_URL}}` reference can arrive empty in the container. If logs show `DATABASE_URL must be set. Did you forget to provision a database?`, replace it with the literal without printing it:

```
railway variable list --service Postgres --kv \
  | python3 -c 'import sys
for line in sys.stdin:
    if line.startswith("DATABASE_URL="):
        sys.stdout.write(line.split("=", 1)[1].rstrip("\r\n"))' \
  | railway variable set DATABASE_URL --stdin --service api --skip-deploys
```

`railway run` injects variables on your machine but does not resolve `postgres.railway.internal`. An empty `railway run` result does not mean a sealed variable is missing inside the container.

### Optional

| Variable | When absent |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Log `DISCORD_BOT_TOKEN not set; Discord bot is offline.` The API still serves. |
| `TELEGRAM_BOT_TOKEN` | Log `TELEGRAM_BOT_TOKEN not set; Telegram bot is disabled.` |
| `SOLANA_RPC_URL` | Public mainnet-beta RPC (`https://api.mainnet-beta.solana.com`). |
| `WEBACY_API_KEY` | Scan alerts skip Webacy holder/sniper/bundler metrics. |
| `SOLANA_TRACKER_API_KEY` | Optional; only used for PnL market-cap history charts. |

`LOG_LEVEL` defaults to `info`. Do not set `SCANNY_PUBLIC_URL`. Card links are `https://scannycards.fun` (`shared/cardDomainPolicy.mjs`). `REPLIT_DEV_DOMAIN` and `REPLIT_DOMAINS` are not required: wallet sign-in accepts an `https` `Origin` that matches `Host` or `X-Forwarded-Host`.

## Team dashboard

Set `ADMIN_DISCORD_TEAM_ORIGIN=https://scannybot.fun` with `ADMIN_VAULT_ONLY=true` to add team sign-in while keeping the vault as the only allowed wallet. Register `https://scannybot.fun/api/admin/auth/discord/callback` on the Discord application matching `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` and `DISCORD_BOT_TOKEN`. Other hosts redirect to the registered origin before OAuth. Only accepted application team members get a session. Membership is rechecked at most once a minute and failed checks deny access. Removing the team origin restores wallet-only access.

The team-only Caller P&L tab reads `/api/admin/caller-performance` every 30 seconds. The server uses `TRADING_DATASET_EXPORT_TOKEN` for the private trader's read-only pilot export at the configured HTTPS signal origin. Only configure `PRIVATE_TRADER_WEBHOOK_URL` for the trusted trader. Reward standing uses the signed lookup described below. Results cover completed round trips and recent open estimates across currently certified groups for each caller. Unconfirmed trades, failed entries and manual wallet activity are excluded. No order or payout controls are part of this panel.

## What the one process serves

`cardDomainGuard` runs first. Then `/api`, then `artifacts/scanner-dashboard/dist` with an SPA fallback to `index.html`. `/api` misses are not rewritten into dashboard HTML.

On `scannycards.fun` and `www.scannycards.fun` the only requests that pass the guard are `GET` and `HEAD`:

- `/api/share/pnl/{token}`
- `/api/share/pnl/{token}/image.png`
- `/api/share/pnl/{token}/x`
- `/api/share/earnings/{token}`
- `/api/share/earnings/{token}/image.png`
- `/api/share/earnings/{token}/x`

Dashboard HTML, assets, `/api/healthz`, and every other API return 404 `Not found` on those hosts. A conflicting `X-Forwarded-Host` does not unlock them.

On the dashboard host:

- `GET /api/healthz` is public and returns `{"status":"ok"}`.
- Wallet bootstrap is public: `GET /api/admin/auth/session`, `POST /api/admin/auth/challenge`, `POST /api/admin/auth/verify`, `POST /api/admin/auth/logout`.
- Signed card previews are public. Every other `/api` route returns 401 `Admin wallet authentication required` until an allowlisted wallet has a server-verified session.
- `GET /` is the public sign-in shell (200). A wallet connection alone is not authorization.
- The session cookie is `Secure` and `HttpOnly` when `NODE_ENV=production`. The dashboard host must be HTTPS.

`/api/share/{pnl|earnings}/{token}` and `.../image.png` return 200 only when the token verifies. A fake token is 404. `.../x` is 302 to X's draft endpoint, or 404. Those redirects never point at the dashboard.

Bots and the treasury watcher start only when `NODE_ENV` is exactly `production` (`startLiveWorkers`). Any other value logs `Live bots and treasury watcher are disabled outside production; preview API remains available.` and does not consume messages or watch payments.

## Postgres schema

Apply the Drizzle schema once, inside the network that can see `postgres.railway.internal`. The image still has `drizzle-kit` because `NODE_ENV=production` is set after install.

```
railway ssh --service api -- pnpm --filter @workspace/db run push
```

Use `push`, not `push-force`. Legacy vault tables stay. If the prompt offers a drop, abort.

Local alternative, after `railway ssh keys add` if Railway has no key for you:

```
railway connect Postgres --tunnel-only -P 15432
```

Point a local `DATABASE_URL` at `127.0.0.1:15432` for that one command. Do not use `railway run` alone; the internal hostname will not resolve.

## Domains

Both public hosts terminate on service `api`, same `targetPort` as `PORT`. A custom domain with no `targetPort` is unroutable (HTTP 000) even with a valid certificate.

Do not run these until cutover is approved. Each custom domain gets its own `*.up.railway.app` CNAME and its own `_railway-verify` TXT. Apex and `www` are different records. Do not reuse the apex target or token for `www`.

```
railway domain --service api --port 8080
railway domain <dashboard-host> --service api --port 8080
railway domain scannycards.fun --service api --port 8080
railway domain www.scannycards.fun --service api --port 8080
railway domain status <host> --service api --json
railway domain update <host> --port 8080 --service api
```

Replace `8080` if `PORT` is something else. `<dashboard-host>` is the admin site, not `scannycards.fun`. No dashboard hostname is attached today (`railway domain list --service api` is empty).

`railway domain --service api` with no host creates a `*.up.railway.app` domain. That is a side effect, not a list. List with `railway domain list --service api --json`.

## Smoke checklist

Logs:

```
railway logs --service api
```

Production JSON (pino, not pretty). Pass:

- `"msg":"Server listening"` and the configured port.
- No `Live bots and treasury watcher are disabled outside production`.
- Discord: `Discord bot connected`, or `DISCORD_BOT_TOKEN not set; Discord bot is offline.`
- Telegram: `Telegram bot connected`, or `TELEGRAM_BOT_TOKEN not set; Telegram bot is disabled.`

`Treasury payout watcher failed` after a schema miss or a bad RPC does not mean the watcher failed to start. It only starts in production; there is no separate "watcher started" line.

HTTP, after the service domain or custom DNS answers. Substitute the live origin.

```
curl -sS -D - https://<dashboard-host>/api/healthz -o /tmp/scanny-health.json
curl -sS -o /dev/null -w 'dashboard %{http_code}\n' https://<dashboard-host>/
curl -sS -o /dev/null -w 'card-root %{http_code}\n' https://scannycards.fun/
curl -sS -o /dev/null -w 'card-health %{http_code}\n' https://scannycards.fun/api/healthz
curl -sS -o /dev/null -w 'card-www %{http_code}\n' https://www.scannycards.fun/
curl -sS -D - -o /dev/null "https://scannycards.fun/api/share/pnl/<real-token>"
curl -sS -D - -o /dev/null "https://scannycards.fun/api/share/earnings/<real-token>"
```

Expect:

- Dashboard `/api/healthz`: 200 and `{"status":"ok"}`.
- Dashboard `/`: 200 HTML (sign-in shell). `GET /api/overview` without a session: 401.
- Card host `/`, `/api/healthz`, and `www`: 404 `Not found`.
- A real signed share URL: 200 `text/html`. `.../image.png`: 200 `image/png`. A made-up token: 404, which does not prove the route is down. `.../x`: 302, not 200.

Before `scannycards.fun` DNS points here, the card-host checks cannot pass against this service. The `*.up.railway.app` host is the dashboard-host check only.

## Optional caller reward notifications

The API can look up a caller's saved payout address and watch a second public address for finalized payments. Leave both settings unset to keep only the normal treasury watcher.

- Set `REWARD_PAYOUT_WALLET_ADDRESS` to the dedicated payer's public address, separate from the treasury. Keep all signing keys outside Scanny. Reserve this address for caller rewards because the watcher treats matching transfers as earnings.
- Set `REWARD_RECIPIENT_TOKEN` to a separate random secret of 32–256 printable, non-space ASCII characters. Share it only with the private payout operator. It allows only `GET /api/admin/trading/reward-recipient?callerId=<id>` with bearer authentication. Use a different token for dataset exports.
- The response contains the caller ID, wallet, payer and `watcherReady`. An unknown caller, revoked certification, conflicting registrations or a shared wallet yields a null wallet. This checks the saved registration only. It does not establish wallet ownership.
- The first successful poll records the current chain position for that payer. Wait for `watcherReady` before sending. This flag indicates initialization only. Monitor watcher health separately. Later finalized payments feed the existing private earnings-card queue. Earlier transfers are skipped.

The API has no payout approval or signing route. Disabling the watcher does not cancel transactions already submitted.

## Caller standing

For certified callers, `/callstatus` requests the caller's current points and suspension flag from the private trader. The bot uses the existing HTTPS `PRIVATE_TRADER_WEBHOOK_URL` ending in `/signals` and signs a separate request to `/reward-standing`. No payout credentials or trade history are needed. Ledger calculations expire after 15 minutes. An unavailable or inconsistent response leaves the caller’s certification and recent calls visible without confirming monetization. Paper mode is labeled separately.

Discord replies are ephemeral. Telegram uses the originating group for call history and sends the result directly to the user. If the bot cannot open the DM, it posts only instructions to start a private conversation.
