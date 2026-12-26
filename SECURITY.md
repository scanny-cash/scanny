# Security Policy

## Supported Versions

Security fixes are applied to the `main` branch and deployed to production.

| Branch / Version | Supported |
| :--- | :--- |
| `main` (current production) | Yes |
| Older commits / forks | No |

## Reporting a Vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

Please submit vulnerabilities privately through GitHub Security Advisories:

- [Open a private security advisory](https://github.com/scanny-cash/scanny/security/advisories/new)

Include reproduction steps, affected files or routes, and expected vs. actual security impact. Omit real secrets, private keys, wallet seed phrases, and personal data.

## Security Model & Boundaries

This repository (`scanny-cash/scanny`) contains the public, MIT-licensed scanner, bot integrations, card renderers, dashboard, and read-only analytics API:

- **No trading signers or vault private keys:** Private keys never enter this service or repository.
- **Admin access:** Protected by short-lived, one-use, domain-bound Ed25519 vault wallet challenges, explicit HTTPS origin allowlists, and short-lived HttpOnly cookies.
- **Machine integrations:** Outbound webhooks use timestamped HMAC-SHA256 signatures; read-only dataset export endpoints require a dedicated scoped bearer token.
- **Proprietary strategy & execution systems:** Trading algorithms, execution workers, and ML models live outside this repository.

## Disclosure Process

We aim to acknowledge reports within 72 hours and coordinate remediation before public disclosure. Good-faith security research against this codebase is welcome; please avoid testing against live user accounts, production Discord/Telegram communities, or third-party services without authorization.
