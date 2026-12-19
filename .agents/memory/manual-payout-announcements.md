---
name: Manual payout announcements
description: Caller earnings cards and bot announcements for manually sent payouts.
---

Caller payout ledger entries are simulated until an admin confirms that the funds were manually sent. Only after that confirmation should the bot announce the payout in the originating Discord channel or Telegram group, mention the caller, and attach the payout earnings card.

**Why:** The user specified that the bot should post the earnings message when winnings are sent manually, not when the simulated ledger entry is created.

**How to apply:** Trigger the group announcement from an authenticated admin payout-confirmation action. Do not broadcast on simulated vault settlement.
