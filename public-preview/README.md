# Scanny

### A live Solana callout feed and token analytics dashboard.

Scanny helps communities review Solana contract-address callouts with market data, token risk indicators, and caller performance context across Discord, Telegram, and a web dashboard.

## What Scanny offers

- Scan Solana contract addresses from Discord and Telegram.
- Review available token market data and risk indicators.
- Follow caller activity and performance history in a live feed.
- Browse the feed and caller leaderboard from a browser dashboard.

## Caller rewards

Scanny includes a caller rewards program that recognizes eligible caller activity. Reward amounts and account details are not published in this overview.

Scanny presents information and analytics; it does not execute token purchases.

## Public preview

This repository includes a small source preview of Scanny's real public-facing feed UI. It is not the complete application or bot.

The source preview includes:

- The caller callout card used by the dashboard.
- The address-copy button used by the callout card.
- The minimal display types those components need.

It does not connect to live data or include bot/server code, admin or payment workflows, credentials, user records, or internal operational details. The UI uses Tailwind utility classes.

## Check the code

Install dependencies and compile the TypeScript components:

```sh
pnpm install
pnpm build
pnpm test
```

The build compiles the published source components, and the tests cover the shared formatting logic. This preview does not simulate callers or transactions.
