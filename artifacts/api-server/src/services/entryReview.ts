import { sql } from "drizzle-orm";

// An audit can annotate an original scan without overwriting the price it
// actually reported. Bind the decision to that call, mint and group only.
// Use with the unaliased calls table (also when joining the caller profile).
export const invalidEntry = sql<boolean>`(
  "calls"."entry_price_usd" <= 0 or exists (
    select 1 from token_scans reviewed
    where reviewed.guild_id = "calls"."guild_id" and reviewed.mint = "calls"."mint"
      and reviewed.scanned_at between "calls"."called_at" - interval '30 seconds' and "calls"."called_at"
      and reviewed.raw_snapshot #>> '{_outcomeReview,callId}' = "calls"."id"::text
      and reviewed.raw_snapshot #>> '{_outcomeReview,reason}' in ('retired_pool','conflicting_pools')
  )
)`;
