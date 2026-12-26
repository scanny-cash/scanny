# Automated caller rewards

Scanny can pay monetized callers their share of a closed trade on its own. It is **off by default**. With nothing configured the app behaves exactly as before: rewards are sent by hand and the treasury watcher delivers the earnings card.

## What it does

1. **Accrues.** When a trading-wallet position that was matched to a call closes in profit, the worker writes one row to `caller_reward_payouts`. The reward is the caller's share (50% by default) of the realized SOL profit after network fees, rounded down. A position can only ever have one row.
2. **Decides.** A reward is either queued (`pending`) or parked for a person (`held`), with the reason recorded.
3. **Sends.** In live mode the worker signs a plain SOL transfer from the payout wallet to the caller's saved payout wallet and broadcasts it.
4. **Confirms.** The reward is marked `confirmed` only once the transfer is finalized on-chain. The existing earnings-card queue then delivers the card.

Only SOL is sent. Positions that used USDC or USDT have no SOL profit figure and are not accrued.

## Modes

| `REWARD_PAYOUTS_MODE` | Accrues | Sends |
| --- | --- | --- |
| `off` (default) | No | No. Transfers that were already broadcast are still followed to completion. |
| `dry_run` | Yes | No. Logs what live mode would send. The key is never loaded. |
| `live` | Yes | Yes |

Run `dry_run` first and check the ledger against a hand calculation before switching to `live`. Rewards accrued in `dry_run` are sent when the mode becomes `live`; cancel any you do not want paid.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `REWARD_PAYOUTS_MODE` | `off` | See above. |
| `REWARD_PAYOUTS_START_AT` | none, required | ISO time with a zone, e.g. `2026-12-26T00:00:00Z`. Only positions closed at or after this are ever accrued. **Set it to after the last position you paid by hand**, or those callers are paid twice. |
| `REWARD_PAYOUT_WALLET_ADDRESS` | none, required for `live` | Public address of the wallet that pays. The key below must resolve to it or nothing is sent. |
| `REWARD_PAYOUT_WALLET_SECRET_KEY` | none, required for `live` | 64-byte Solana secret key, base58 or JSON byte array. Set it as a sealed variable. |
| `REWARD_PAYOUTS_SHARE_BPS` | `5000` | Caller's share of net profit, in basis points. |
| `REWARD_PAYOUTS_MIN_SOL` | `0.01` | Smaller rewards are held. |
| `REWARD_PAYOUTS_AUTO_MAX_SOL` | `1` | Larger rewards are held until an admin approves them. |
| `REWARD_PAYOUTS_HARD_MAX_SOL` | `10` | No single reward above this is sent, approved or not. |
| `REWARD_PAYOUTS_DAILY_MAX_SOL` | `5` | Rolling 24-hour ceiling across all rewards. Sending stops when it is reached. |
| `REWARD_PAYOUTS_RESERVE_SOL` | `0.05` | Balance that must remain in the payout wallet after a send. |
| `REWARD_PAYOUTS_SETTLE_MINUTES` | `15` | How long a position must stay closed before it is accrued. |

`TRADING_WALLET_ADDRESSES` must also be set; positions come from those wallets. An invalid value in any of the above stops sending and is listed under `settings.problems` in the admin response.

The worker starts only when `NODE_ENV=production`, like the other live workers.

### The payout wallet

The secret key lives in the server environment, so treat the payout wallet as a hot wallet:

- Use a **dedicated wallet**, not the treasury or a trading wallet, and keep only a few days of rewards in it. The reserve, per-reward, and daily limits bound the loss if the server is compromised; the wallet balance bounds it absolutely.
- Never commit the key or paste it into chat. It is not logged, stored in the database, or returned by any endpoint.
- If you do point it at the treasury wallet, the treasury watcher already sees the transfer and queues the card; the reward worker detects that and does not queue a second one.

### Database

Two new tables: `caller_reward_payouts` and `caller_reward_payout_controls`. Create them with the normal schema push (see `docs/RAILWAY.md`, "Postgres schema") before setting `REWARD_PAYOUTS_MODE`. Do not use `push-force`. While the mode is `off` the app runs without them: the worker logs one warning at startup and stops, and only `GET /api/admin/reward-payouts` fails.

## Holds

| `holdReason` | Meaning | Clears when |
| --- | --- | --- |
| `caller_not_monetized` | The caller was not certified in that group when the reward accrued. | An admin approves or cancels. |
| `below_minimum` | Under `REWARD_PAYOUTS_MIN_SOL`. | An admin approves or cancels. |
| `above_auto_limit` | Over `REWARD_PAYOUTS_AUTO_MAX_SOL`. | An admin approves or cancels. |
| `manual_hold` | An admin held it. | An admin approves or cancels. |
| `above_hard_limit` | Over `REWARD_PAYOUTS_HARD_MAX_SOL`. | Cannot be approved. Raise the limit or pay by hand and cancel. |
| `no_payout_wallet` | The caller has not saved a wallet. | Automatically, once they run `/wallet`. |
| `invalid_payout_wallet` | The saved wallet is malformed or is the payout wallet itself. | An admin approves after the caller saves a valid wallet; it is checked again and held again if still wrong. |
| `below_rent_minimum` | The transfer would leave a new, empty account below Solana's rent minimum. | An admin approves once the caller's wallet holds some SOL, or cancels. |

## Admin endpoints

All require a signed-in team admin session. Changes also require a same-origin request and record the acting admin in `decided_by`. There is no dashboard panel yet; these are API-only.

| Request | Effect |
| --- | --- |
| `GET /api/admin/reward-payouts?status=&limit=` | Settings, worker state, totals by status, and the ledger. |
| `POST /api/admin/reward-payouts/pause` `{ "paused": true }` | Stops new sends immediately, without a redeploy. `false` resumes. |
| `POST /api/admin/reward-payouts/:id/approve` | `held` to `pending`. Not available for `above_hard_limit` or `no_payout_wallet`. Every send-time check runs again. |
| `POST /api/admin/reward-payouts/:id/hold` | `pending` to `held`. |
| `POST /api/admin/reward-payouts/:id/cancel` | Drops a `pending`, `held`, or `failed` reward for good. |
| `POST /api/admin/reward-payouts/:id/retry` | Re-queues a `failed` reward after checking the chain. See below. |

## How it avoids paying twice

- The ledger is keyed by position (`wallet:mint:first buy time`), enforced by a unique index.
- The transaction signature is saved **before** the transaction is broadcast, and the row moves to `sending` in the same atomic update. A crash at any point leaves a signature to check.
- A `sending` reward is never re-sent on a timer. It returns to the queue only when the chain's finalized height has passed the transaction's last valid height by a 150-block margin **and** the RPC node has shown, using an older signature from this ledger, that it still serves transaction history. If the node cannot show that, the reward becomes `failed` and waits for a person.
- `retry` asks the chain about the old signature first. If that transfer landed, the reward is marked `confirmed` instead of being sent again. If the chain has no record, the request must include `{ "confirmedNotOnChain": true }`, which the admin should only send after checking the signature on an explorer.
- Before broadcasting, the signed bytes are parsed again and must name exactly the payout wallet, the caller's wallet, and the ledger amount.

Use an RPC provider that keeps transaction history (`SOLANA_RPC_URL`). On a node without history the first expired transfer will stop for manual review rather than retry.

## Failure states

`failed` always needs a person. `last_error` says why: rejected on-chain (no funds moved), expired too many times, or expiry could not be proven. Check `transaction_signature` on an explorer, then `retry` or `cancel`.

The worker reports under the `rewardPayouts` operation signal. `worker.blocker` in the admin response names what is stopping sends: `paused`, `config_invalid`, `signer_unavailable`, `signer_mismatch`, `daily_cap`, `insufficient_balance`, or `mode_not_live`.

## Turning it off

Set `REWARD_PAYOUTS_MODE=off` (or pause from the admin endpoint for an immediate stop). In-flight transfers are still followed until they finalize or expire. Remove `REWARD_PAYOUT_WALLET_SECRET_KEY` and move the remaining balance out of the payout wallet if you are not coming back to it.
