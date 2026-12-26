import { and, eq, sql } from "drizzle-orm";
import { db, heliusSwapsTable as swaps, heliusSwapWindowsTable as windows } from "@workspace/db";
import { logger } from "../lib/logger";
import { fetchSwapPage } from "./heliusSwaps";

// Reserve a single page at a time across replicas. Windows are immutable once
// started so a continuation cannot accidentally change its time filters.
// Merge overlapping calls by mint, with a 45s delay for finality and indexing.
export async function queueSwapWindows() {
  await db.execute(sql`
    WITH eligible AS (
      SELECT c.mint, floor(extract(epoch FROM c.called_at))::int + 1 AS start_sec
      FROM calls c JOIN private_trader_signal_outbox o ON c.id = o.call_id
      WHERE c.called_at >= greatest(timestamp '2026-12-26 13:48:00', now() AT TIME ZONE 'UTC' - interval '6 hours')
        AND o.payload #>> '{caller,certifiedAtCall}' = 'true'
        AND o.payload #>> '{scan,priceSource}' IN ('geckoterminal','jupiter')
        AND o.payload #>> '{scan,isPumpFun}' = 'true'
        AND c.mint = o.payload ->> 'mint'
    ), remaining AS (
      SELECT e.mint, greatest(e.start_sec, coalesce(max(w.end_sec),0)) AS lo, e.start_sec + 3600 AS hi
      FROM eligible e LEFT JOIN helius_swap_windows w
        ON w.mint = e.mint AND w.start_sec < e.start_sec + 3600 AND w.end_sec > e.start_sec
      GROUP BY e.mint, e.start_sec
    ), candidates AS (
      SELECT mint, lo, hi, least(hi, lo + 300, floor(extract(epoch FROM now()))::int - 45) AS stop
      FROM remaining WHERE lo < hi
    )
    INSERT INTO helius_swap_windows (mint, start_sec, end_sec)
    SELECT DISTINCT ON (mint) mint, lo, stop FROM candidates
    WHERE stop - lo >= (CASE WHEN EXISTS (SELECT 1 FROM helius_swap_windows w
        WHERE w.mint = candidates.mint AND w.end_sec = candidates.lo) THEN 300 ELSE 60 END) OR (stop > lo AND stop = hi)
    ORDER BY mint, lo, stop DESC ON CONFLICT DO NOTHING
  `);
}

export async function pollSwapPage(url: string, request = fetchSwapPage) {
  const job = await db.transaction(async tx => {
    const [row] = await tx.select().from(windows)
      .where(sql`NOT ${windows.complete} AND ${windows.retryAt} <= now()
        AND ${windows.startSec} > extract(epoch FROM now()) - 86400`)
      .orderBy(windows.pages, windows.retryAt, windows.id)
      .limit(1).for("update", { skipLocked: true });
    if (row) {
      // A timeout or malformed page leaves the previous cursor intact.
      await tx.update(windows).set({ retryAt: sql`now() + interval '90 seconds'` }).where(eq(windows.id, row.id));
    }
    return row;
  });
  if (!job) return;
  const page = await request(url, job.mint, job.startSec, job.endSec, job.paginationToken);
  await db.transaction(async tx => {
    const updated = await tx.update(windows).set({
      paginationToken: page.next, complete: !page.next, pages: job.pages + 1,
      transactions: job.transactions + page.transactions, retryAt: sql`now()`,
    }).where(and(eq(windows.id, job.id), eq(windows.pages, job.pages))).returning({ id: windows.id });
    if (updated.length && page.swaps.length) await tx.insert(swaps).values(page.swaps).onConflictDoNothing();
  });
  return { transactions: page.transactions, observations: page.swaps.length, complete: !page.next };
}

let timer: NodeJS.Timeout | undefined;
export function startSwapTracker() {
  const url = process.env["SOLANA_RPC_URL"];
  if (timer || !url || process.env["HELIUS_SWAP_TRACKER"] === "off") return;
  const rpc = URL.parse(url);
  if (rpc?.protocol !== "https:" || !rpc.hostname.endsWith(".helius-rpc.com")) return;
  let busy = false;
  let nextQueue = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      if (Date.now() >= nextQueue) {
        await queueSwapWindows();
        nextQueue = Date.now() + 60_000;
      }
      const stats = await pollSwapPage(url);
      if (stats) logger.info(stats, "Helius swap page recorded");
    } catch {
      // Never log RPC URLs, provider bodies or transaction details.
      logger.warn("Helius swap collection deferred, preserving the previous checkpoint");
    } finally {
      busy = false;
    }
  };
  // Up to four requests/minute per worker, independent of the number of calls.
  timer = setInterval(() => void tick(), 15_000);
  timer.unref();
  void tick();
}
