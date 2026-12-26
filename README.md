<p align="center">
  <a href="https://scanny.cash"><img src="https://raw.githubusercontent.com/scanny-cash/.github/main/assets/scanny-banner.png" alt="Scanny — Social Trading Rewards" width="100%" /></a>
</p>

<h3 align="center">Social Trading Rewards</h3>
<p align="center">Solana callout analytics for Discord and Telegram.</p>
<p align="center"><a href="https://scanny.cash">Website</a> · <a href="https://github.com/scanny-cash/scanny/issues">Report an issue</a> · <a href="public-preview/README.md">UI source preview</a></p>

## What Scanny does

Scanny turns contract-address callouts into trackable events. It combines token market data and risk indicators with caller histories, performance metrics and shareable cards.

- **Scan:** Review Solana tokens from Discord or Telegram.
- **Track:** Follow callout activity, caller performance and market-cap peaks.
- **Share:** Generate PnL cards and earnings cards from recorded results.
- **Recognize:** Review qualifying callers for the Scanny rewards program.

The documented standard eligibility gate is at least 10 recorded calls and a 60% hit rate, where a hit is a market-cap peak of at least 1.5× from entry. Certification is reviewed by an administrator; exceptions may apply. Scanny does not execute token purchases, and eligibility does not guarantee payment.

## Repository map

| Path | Purpose |
| :--- | :--- |
| [`artifacts/api-server`](artifacts/api-server) | Scanner, bot integrations, card rendering and backend API |
| [`artifacts/scanner-dashboard`](artifacts/scanner-dashboard) | React caller feed and administration interface |
| [`lib`](lib) | Shared libraries and database schema |
| [`public-preview`](public-preview) | Isolated UI component preview |
| [`docs`](docs) | Deployment and operational documentation |

## Development

This is a TypeScript pnpm workspace. Start with the included documentation before connecting external services or live bot credentials.

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
```

For the API tests (without starting production consumers):

```sh
pnpm --filter @workspace/api-server exec vitest run
```

The dashboard can be started separately with `pnpm --filter @workspace/scanner-dashboard run dev`. See [development notes](replit.md) and [deployment documentation](docs/RAILWAY.md) for configuration and environment requirements. Never commit credentials or run duplicate production bot consumers.

## Security

Please report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/scanny-cash/scanny/security/advisories/new) instead of opening a public issue. See [SECURITY.md](SECURITY.md) for scope and security boundaries.

## License

This repository's source code is licensed under the [MIT License](LICENSE). Scanny brand assets (logos, banners, and marks) remain All Rights Reserved.

## Feedback

Use [GitHub Issues](https://github.com/scanny-cash/scanny/issues) for reproducible bugs or feature requests. Please omit private wallet information, authentication tokens and personal data from reports.

Scanny provides information and caller analytics, not investment advice. Past results are not guarantees of future performance.
