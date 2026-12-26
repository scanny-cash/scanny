import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { CERTIFICATION_RULES } from "./certificationEngine";

export type CallerToSync = { callerId: number; guildId: string };

// Reconcile only explicitly linked entry scans. A historical guess based on
// similar prices, timestamps or mint alone is not enough to change a score.
// The conditional update and evidence insert commit as one statement. Never
// overwrite the current mark or a fixed-horizon checkpoint with an old high.
export async function reconcileScanPeaks(windowStart: Date, now: Date, writer: Pick<typeof db, "execute"> = db) {
  const gate = CERTIFICATION_RULES.MIN_NET_POSITIVE_MULTIPLIER;
  const result = await writer.execute<CallerToSync>(sql`
    with candidates as (
      select distinct on (c.id)
        c.id, s.scanned_at, s.price_usd, s.market_cap_usd,
        c.ath_market_cap_usd / c.entry_market_cap_usd as previous_cap_x,
        s.market_cap_usd / c.entry_market_cap_usd as cap_x,
        s.price_usd / c.entry_price_usd as price_x
      from calls c
      join token_scans e on e.guild_id = c.guild_id and e.mint = c.mint
        and e.scanned_at = c.called_at
        and e.raw_snapshot #>> '{_botContext,entryCallId}' = c.id::text
        and coalesce(e.raw_snapshot #>> '{_outcomeReview,reason}', '') not in ('retired_pool','conflicting_pools')
        and e.price_usd = c.entry_price_usd and e.market_cap_usd = c.entry_market_cap_usd
      join token_scans s on s.guild_id = c.guild_id and s.mint = c.mint
        and s.scanned_at > c.called_at and s.scanned_at <= c.called_at + interval '24 hours'
        and s.scanned_at <= ${now.toISOString()}::timestamp
        and s.pair_address = e.pair_address
      where c.called_at >= ${windowStart.toISOString()}::timestamp
        and c.entry_price_usd > 0 and c.entry_market_cap_usd > 0
        and e.pair_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
        and e.liquidity_usd > 0 and e.liquidity_usd < 'Infinity'::float8
        and s.liquidity_usd > 0 and s.liquidity_usd < 'Infinity'::float8
        and s.price_usd > 0 and s.price_usd < 'Infinity'::float8
        and s.market_cap_usd > c.ath_market_cap_usd and s.market_cap_usd < 'Infinity'::float8
        and e.raw_snapshot #>> '{dataSources,0}' in ('geckoterminal', 'jupiter')
        and s.raw_snapshot #>> '{dataSources,0}' in ('geckoterminal', 'jupiter')
        and e.raw_snapshot ->> 'marketCapBasis' in ('market_cap', 'fdv')
        and s.raw_snapshot ->> 'marketCapBasis' = e.raw_snapshot ->> 'marketCapBasis'
        and s.raw_snapshot -> 'quoteRequestedAtMs' > to_jsonb(extract(epoch from c.called_at) * 1000)
        and s.raw_snapshot -> 'quoteRequestedAtMs' <= to_jsonb(extract(epoch from s.scanned_at) * 1000)
        and s.price_usd > c.entry_price_usd
        and (s.market_cap_usd < ${gate} * c.entry_market_cap_usd
             or s.price_usd >= ${gate} * c.entry_price_usd)
      order by c.id, s.market_cap_usd desc, s.scanned_at, s.id
    ), raised as (
      update calls c set
        ath_market_cap_usd = v.market_cap_usd,
        ath_price_usd = greatest(c.ath_price_usd, v.price_usd),
        ath_multiplier = greatest(c.ath_multiplier, v.price_x, v.cap_x)
      from candidates v
      where c.id = v.id and c.ath_market_cap_usd < v.market_cap_usd
      returning c.id, c.caller_id, c.guild_id, v.scanned_at, v.price_usd, v.market_cap_usd,
                v.previous_cap_x, v.cap_x, greatest(v.price_x, v.cap_x) as observed_x
    ), recorded as (
      insert into call_peak_observations(call_id, observed_at, price_usd, market_cap_usd, ath_multiplier)
      select id, scanned_at, price_usd, market_cap_usd, observed_x from raised
      returning call_id
    )
    select distinct r.caller_id as "callerId", r.guild_id as "guildId"
    from raised r join recorded on recorded.call_id = r.id
    where r.previous_cap_x < ${gate} and r.cap_x >= ${gate}
  `);
  return result.rows;
}
