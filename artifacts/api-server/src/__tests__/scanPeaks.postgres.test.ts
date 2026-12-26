import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";

// Run against a local Postgres with the workspace schema. Every DML target
// is shadowed by an empty temporary table on the same transaction connection.
const testUrl = process.env.SCANNY_TEST_DATABASE_URL;
it.skipIf(!testUrl)("recovers a missed liquid peak exactly once without changing the current mark", async () => {
  expect(new URL(testUrl!).hostname).toBe("127.0.0.1");
  vi.stubEnv("DATABASE_URL", testUrl!);
  const { db, pool } = await import("@workspace/db");
  const { scoredCallFields, evaluateCallerCertification } = await import("../services/certificationEngine");
  const { callsTable } = await import("@workspace/db/schema");
  const { reconcileScanPeaks } = await import("../services/scanPeaks");
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`
        create temporary table call_outcome_snapshots on commit drop as select * from public.call_outcome_snapshots with no data;
        create temporary table calls on commit drop as select * from public.calls with no data;
        create temporary table token_scans on commit drop as select * from public.token_scans with no data;
        create temporary table call_peak_observations on commit drop as select * from public.call_peak_observations with no data;
        insert into calls(id, caller_id, guild_id, mint, entry_price_usd, entry_market_cap_usd,
          ath_price_usd, ath_market_cap_usd, ath_multiplier, current_market_cap_usd, called_at)
        select id, 7, 'guild', 'mint', 0.000007129, 7120, 0.000007129, 7120, 1, 4500,
          timestamp '2026-12-26 05:24:35.896' from generate_series(638,639) id;
        insert into token_scans(id, guild_id, mint, pair_address, scanned_at, price_usd,
          market_cap_usd, liquidity_usd, raw_snapshot)
        select 1, guild_id, mint, repeat('P',32), called_at, entry_price_usd, entry_market_cap_usd,
          4908.55, '{"dataSources":["geckoterminal"],"marketCapBasis":"market_cap","_botContext":{"entryCallId":638}}'
        from calls where id = 638;
        insert into token_scans(id, guild_id, mint, pair_address, scanned_at, price_usd,
          market_cap_usd, liquidity_usd, raw_snapshot)
        select i, case when i=3 then 'other' else 'guild' end, case when i=4 then 'other' else mint end,
          repeat(case when i=5 then 'Q' else 'P' end,32),
          called_at + case when i=6 then interval '25 hours' else interval '97.09 seconds' end,
          case when i=7 then 0.000008 else 0.0000127 end,
          case when i=2 then 12684 else 22000 end, case when i=8 then 0 else 6795.58 end,
          jsonb_build_object('quoteRequestedAtMs',extract(epoch from called_at)*1000 +
            case when i=9 then -1000 else 94000 end,
            'marketCapBasis',case when i=10 then 'fdv' else 'market_cap' end,
            'dataSources',case when i=11 then '[]'::jsonb else '["geckoterminal"]'::jsonb end)
        from calls cross join generate_series(2,11) i where id=638;
      `);
      const start = new Date("2026-12-26T05:00:00Z");
      const end = new Date("2026-12-27T07:00:00Z");
      expect(await reconcileScanPeaks(start, new Date("2026-12-26T05:25:00Z"), tx)).toEqual([]);
      expect(await reconcileScanPeaks(start, end, tx)).toEqual([{ callerId: 7, guildId: "guild" }]);
      expect(await reconcileScanPeaks(start, end, tx)).toEqual([]);
      const before = await tx.select(scoredCallFields).from(callsTable);
      expect(evaluateCallerCertification(before, +end)).toMatchObject({
        totalCallsCount: 1, positiveCallsCount: 1, unverifiedCallsCount: 1, hitRatePct: 100,
      });
      await tx.execute(sql`insert into call_outcome_snapshots (call_id,mint,price_usd,liquidity_usd,
        return_multiple, pair_dead, target_at, captured_at) values (639,'mint',0.000004,1000,0.56,false,now(),now())`);
      // A terminal quote after the 24h window cannot prove an intraday miss.
      await tx.execute(sql`update call_outcome_snapshots set
        target_at=timestamp '2026-12-27 05:24:35.896',
        captured_at=timestamp '2026-12-27 05:25:01'`);
      const late = await tx.select(scoredCallFields).from(callsTable);
      expect(evaluateCallerCertification(late, +end).unverifiedCallsCount).toBe(1);
      await tx.execute(sql`update call_outcome_snapshots set
        target_at=timestamp '2026-12-26 05:29:35.896',
        captured_at=timestamp '2026-12-26 05:30:01'`);
      const after = await tx.select(scoredCallFields).from(callsTable);
      expect(evaluateCallerCertification(after, +end)).toMatchObject({
        totalCallsCount: 2, positiveCallsCount: 1, unverifiedCallsCount: 0, hitRatePct: 50,
      });
      await tx.execute(sql`update token_scans set raw_snapshot=raw_snapshot ||
        '{"_outcomeReview":{"callId":638,"reason":"retired_pool"}}'::jsonb where id=1`);
      const reviewed = await tx.select(scoredCallFields).from(callsTable);
      expect(evaluateCallerCertification(reviewed, +end)).toMatchObject({
        totalCallsCount: 1, positiveCallsCount: 0, unverifiedCallsCount: 1, hitRatePct: 0,
      });
      await tx.execute(sql`update token_scans set raw_snapshot=raw_snapshot ||
        '{"_outcomeReview":{"callId":638,"reason":"conflicting_pools"}}'::jsonb where id=1`);
      const conflict = await tx.select(scoredCallFields).from(callsTable);
      expect(evaluateCallerCertification(conflict, +end).unverifiedCallsCount).toBe(1);
      const calls = await tx.execute(sql`select id, ath_market_cap_usd, current_market_cap_usd from calls order by id`);
      expect(calls.rows).toEqual([
        { id: 638, ath_market_cap_usd: 12684, current_market_cap_usd: 4500 },
        { id: 639, ath_market_cap_usd: 7120, current_market_cap_usd: 4500 },
      ]);
      const peaks = await tx.execute(sql`select call_id, market_cap_usd,
        observed_at = timestamp '2026-12-26 05:26:12.986' as correct_time from call_peak_observations`);
      expect(peaks.rows).toEqual([{ call_id: 638, market_cap_usd: 12684, correct_time: true }]);
    });
  } finally {
    await pool.end();
    vi.unstubAllEnvs();
  }
});
