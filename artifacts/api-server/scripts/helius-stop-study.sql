-- Read-only. The first observed SOL swap after the call second is the baseline.
-- A scan of every page is required for a result. Unsupported trades, execution
-- latency, slippage and network fees are outside this market-price study.
WITH eligible AS (
  SELECT c.id, c.mint, floor(extract(epoch FROM c.called_at))::int + 1 AS lo
  FROM calls c JOIN private_trader_signal_outbox o ON c.id = o.call_id
  WHERE c.called_at >= greatest(timestamp '2026-12-26 13:48:00', now() AT TIME ZONE 'UTC' - interval '7 days')
    AND o.payload #>> '{caller,certifiedAtCall}' = 'true'
    AND o.payload #>> '{scan,priceSource}' IN ('geckoterminal','jupiter')
    AND o.payload #>> '{scan,isPumpFun}' = 'true'
    AND c.mint = o.payload ->> 'mint'
), coverage AS (
  SELECT e.id, e.mint, e.lo,
    coalesce(range_agg(int4range(w.start_sec, w.end_sec)) FILTER (WHERE w.complete)
      @> int4range(e.lo, e.lo + 3600), false) AS paged
  FROM eligible e LEFT JOIN helius_swap_windows w
    ON w.mint=e.mint AND w.end_sec > e.lo AND w.start_sec < e.lo+3600
  GROUP BY e.id,e.mint,e.lo
), path AS (
  SELECT c.id, s.block_time - c.lo + 1 AS delay_sec,
    row_number() OVER sequence AS n,
    s.price_sol / first_value(s.price_sol) OVER sequence AS multiple
  FROM coverage c JOIN helius_swaps s ON s.mint=c.mint
    AND s.block_time >= c.lo AND s.block_time < c.lo+3600
  WINDOW sequence AS (PARTITION BY c.id ORDER BY s.slot,s.tx_index,s.log_index)
), study AS (
  SELECT c.id,c.paged,count(p.n) AS swaps,
    min(p.delay_sec) FILTER (WHERE n=1) AS entry_delay_sec,
    min(n) FILTER (WHERE multiple <= 0.95) AS dip,
    min(n) FILTER (WHERE multiple >= 2) AS doubled,
    min(n) FILTER (WHERE multiple >= 10) AS tenfold
  FROM coverage c LEFT JOIN path p ON p.id=c.id
  GROUP BY c.id,c.paged
)
SELECT id, paged, swaps, entry_delay_sec,
  CASE WHEN paged AND swaps >= 2 AND entry_delay_sec <= 30 THEN doubled IS NOT NULL END AS observed_2x,
  CASE WHEN paged AND entry_delay_sec <= 30 AND doubled IS NOT NULL THEN coalesce(dip < doubled,false) END AS observed_dip_before_2x,
  CASE WHEN paged AND entry_delay_sec <= 30 AND tenfold IS NOT NULL THEN coalesce(dip < tenfold,false) END AS observed_dip_before_10x
FROM study ORDER BY id DESC;
