# Provider capacity and safe simulation

Checked against provider documentation on 2026-12-20. Quotas and prices can change; confirm them in the provider account before using a live probe or estimating a paid plan.

## Current scanner demand

`scanSolanaTokenLive` sends these requests for each new mint:

| Provider | Exact route or method | Requests per scan | What is known |
| --- | --- | ---: | --- |
| DexScreener | `GET /latest/dex/tokens/{mint}` | 1 | The public reference lists endpoint-specific quotas. I could not confirm a published quota for this exact route, so do not apply another route's limit to it. |
| RugCheck | `GET /v1/tokens/{mint}/report/summary` | 1 | The current request is unauthenticated. RugCheck's setup guide documents 1 request/second for the public route; its free keyed option documents 3 requests/second for cached reports. |
| Solana RPC | `getTokenSupply` and `getTokenLargestAccounts` | 2 | The code uses `SOLANA_RPC_URL`, otherwise the shared public mainnet endpoint. Solana documents 100 requests per 10 seconds per IP, 40 requests per 10 seconds per method, and 40 concurrent connections for public endpoints; they have no SLA. |
| Solana Tracker | `GET /tokens/{mint}` and `GET /tokens/{mint}/holders?enrich=age` | 2, if configured | Results are cached in memory by mint for 60 seconds. The free Data API plan documents 2,500 requests/month and 3 requests/second. |

At 1,000 scans/minute with new mints and no cache hits, that is **about 67 requests/second without Solana Tracker and 100 requests/second with it**. Each RPC method would receive about 16.7 calls/second, or 167 calls/10 seconds, which exceeds the documented 40-per-method limit; the 33.3 RPC calls/second combined also exceed the documented 100-per-10-second public endpoint limit. This is a request-demand estimate, not a measured capacity claim. Repeated mints can reduce Solana Tracker requests through the current 60-second in-memory cache; that cache is process-local and does not reduce DexScreener, RugCheck, or RPC calls.

The Telegram update loop awaits command processing sequentially. The Discord bot starts one client without sharding configuration. The mock harness below exercises the real scanner function, but excludes database writes, bot polling, command routing, real Discord/Telegram delivery, and other deployment resources. It cannot establish end-to-end production capacity.

## Provider plan references

- **DexScreener:** [API reference](https://docs.dexscreener.com/api/reference) and [API terms](https://docs.dexscreener.com/api/api-terms-and-conditions). The reference lists 300 requests/minute for `/tokens/v1/{chainId}/{tokenAddresses}` and 60/minute for some other routes, but does not document the current `/latest/dex/tokens/{mint}` route's limit. Paid specifications and rate limits are shown during API checkout; public numeric paid limits remain unconfirmed.
- **RugCheck:** [API setup](https://fluxrpc.com/docs/rugcheck/getting-started) and [RugCheck plans](https://fluxrpc.com/rugcheck). The unauthenticated route in this code is documented at 1 request/second. The free keyed plan is $0/month and 3 requests/second, with cached reports only. Paid plans list Basic at $40/month and 10 requests/second, Business at $100/month and 100 requests/second, and Pro at $500/month and 500 requests/second. Confirm current prices and whether the scanner's route/features are covered before upgrading.
- **Solana Tracker Data API:** [Overview](https://docs.solanatracker.io/data-api/overview) and [pricing](https://docs.solanatracker.io/pricing). The free plan is €0, 2,500 requests/month, and 3 requests/second. Paid tiers list Advanced at €50/month and 200,000 requests/month, Pro at €200/month and 1,000,000/month, Premium at €397/month and 10,000,000/month, Business at €599/month and 25,000,000/month, and Enterprise at €1,499/month and 100,000,000/month. The table shows no general RPS cap for Advanced and Pro; Premium and higher do not list a numeric RPS in that table. Confirm current limits in the account before upgrading.
- **Solana public RPC:** [Solana RPC options](https://solana.com/rpc). Official shared endpoints are for development/testing, have no SLA, and are not intended for production. Published shared limits are 100 requests/10 seconds per IP, 40 requests/10 seconds to one method, and 40 concurrent connections. The app's configured dedicated provider, if any, has its own plan and method costs; that account's limits remain unconfirmed.
- **Telegram:** [Bot FAQ rate limits](https://core.telegram.org/bots/faq#my-bot-is-hitting-limits-how-do-i-avoid-this) and [Bot API](https://core.telegram.org/bots/api). The mock sender models 20 messages/minute per group and approximately 30 messages/second global free broadcast. Paid broadcast allows up to 1,000 messages/second for 0.1 Telegram Stars per message, but does not remove the per-group limit.
- **Discord:** [Rate limits](https://discord.com/developers/docs/topics/rate-limits). Limits are route- and bucket-dependent and should be read from response headers. The mock sender only applies a Discord global rate when an explicit scenario value is provided; it does not assume a universal Discord quota.

## Mock-only benchmark

The default command is isolated: all provider requests are intercepted and answered with local fixtures. Unknown hosts are blocked. It does not use bot tokens, database credentials, or provider API keys, and it does not send any traffic to external providers.

```sh
pnpm --filter @workspace/api-server run capacity:simulate
```

Example free-tier scenario with a 1,000-scans/minute target:

```sh
pnpm --filter @workspace/api-server run capacity:simulate -- \
  --scans-per-minute=1000 \
  --duration-seconds=60 \
  --concurrency=20 \
  --groups=1000 \
  --platform=mixed \
  --mock-latency-ms=100 \
  --provider-limits=rugCheck=1,solanaTracker=3
```

The rate limits in that example are simulated assumptions, not a live provider test. Use `--provider-fail-every=dexScreener=10` to inject a mock failure every tenth DexScreener request. `--no-tracker` models a deployment without a configured Tracker key. `--platform=telegram` exercises the simulated Telegram group/global limits; override those assumptions with `--telegram-group-per-minute=N` and `--telegram-global-rps=N`. Discord's scenario limit can be set with `--discord-global-rps=N`; this value is not a platform guarantee.

The report includes scan throughput and latency percentiles, maximum and end-of-load queue depth, provider request/error/rate-limit counts, fake outbound delivery and throttling counts, and retries. Retries are zero because the current provider scan path does not retry failed requests. Results are a local model only; the provider latency and failure rates are supplied simulation inputs.

## Live probe guardrails

No live probe has been run. Live mode is disabled unless the operator explicitly sets both `PROVIDER_PROBE_ENABLED=true` and `PROVIDER_PROBE_APPROVED=true`, selects one provider, supplies a mint, and sets all request/rate/duration/cost caps below. The code hard-caps a probe at 5,000 requests, 300 seconds, and 100 requests/second. It runs requests sequentially, stops on the first network error, timeout, 429, or server error, and never retries.

Live mode requires:

- `PROVIDER_PROBE_PROVIDER` — exactly one of `dexScreener`, `rugCheck`, `solanaRpc`, or `solanaTracker`
- `PROVIDER_PROBE_MINT` — a valid Solana token mint
- `PROVIDER_PROBE_REQUESTS_PER_SECOND` and `PROVIDER_PROBE_APPROVED_MAX_RPS` — requested rate must not exceed the approved rate
- `PROVIDER_PROBE_MAX_REQUESTS` and `PROVIDER_PROBE_MAX_DURATION_SECONDS`
- `PROVIDER_PROBE_COST_PER_REQUEST_USD` and `PROVIDER_PROBE_COST_CEILING_USD` — estimated maximum cost must fit under the stated ceiling

Run only after the user approves the selected provider and exact caps:

```sh
pnpm --filter @workspace/api-server run capacity:simulate -- --mode=live-probe
```

The live probe requires a dedicated `SOLANA_RPC_URL` instead of the shared public endpoint. Solana Tracker's key is read from `SOLANA_TRACKER_API_KEY` and is never printed. The operator-provided per-request cost must conservatively represent the selected provider plan; if usage is billed by credits or different methods have different prices, calculate a conservative estimate before approving the probe. A live probe measures only the selected provider route and does not prove whole-bot capacity.
