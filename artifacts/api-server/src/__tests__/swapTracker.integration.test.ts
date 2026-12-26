import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, callersTable, callsTable, heliusSwapWindowsTable as windows, heliusSwapsTable as swaps,
  privateTraderSignalOutboxTable as signals } from "@workspace/db";
import { pollSwapPage, queueSwapWindows } from "../services/swapTracker";

// Run manually against a disposable, empty local test database after schema push.
it.skipIf(process.env["SCANNY_TEST_SWAP_DB"] !== "1" || !/^postgresql:\/\/[^/]+@127\.0\.0\.1:/.test(process.env["DATABASE_URL"] ?? ""))
("deduplicates calls, leases a page and commits its swaps with the continuation", async () => {
  const mint = randomUUID();
  const [caller] = await db.insert(callersTable).values({ discordUserId: mint, username: mint, displayName: mint }).returning();
  const when = new Date(Date.now() - 650_000);
  for (const offset of [0, 10, 20]) {
    const [call] = await db.insert(callsTable).values({ callerId: caller!.id, mint, symbol: "test", name: "test",
      entryPriceUsd: 1, entryMarketCapUsd: 1, currentPriceUsd: 1, currentMarketCapUsd: 1, athPriceUsd: 1,
      athMarketCapUsd: 1, calledAt: new Date(+when + offset * 1000) }).returning();
    await db.insert(signals).values({ callId: call!.id, payload: {mint, caller: {certifiedAtCall: true},
      scan: {priceSource: "jupiter", isPumpFun: true}} });
  }
  await queueSwapWindows();
  const [job] = await db.select().from(windows).where(eq(windows.mint, mint));
  expect(job!.startSec).toBe(Math.floor(+when / 1000) + 1);
  const swap = {mint, blockTime: job!.startSec, slot: 1, txIndex: 1, logIndex: 1, venue: "pump" as const,
    buy: true, priceSol: 1, quoteLamports: "1000000000", baseAtoms: "1000000", decimals: 6};
  const page = { transactions: 1, swaps: [swap], next: "token" };
  await pollSwapPage("fixture", async () => page);
  await expect(pollSwapPage("fixture", async () => {throw new Error("offline");})).rejects.toThrow("offline");
  const [saved] = await db.select().from(windows).where(eq(windows.id, job!.id));
  expect(saved).toMatchObject({ pages: 1, paginationToken: "token", complete: false });
  await db.update(windows).set({retryAt: new Date(0)}).where(eq(windows.id, job!.id));
  await pollSwapPage("fixture", async (_url, _mint, from, until, token) => {
    expect([from, until, token]).toEqual([job!.startSec, job!.endSec, "token"]);
    return {...page, next: null};
  });
  await queueSwapWindows();
  const jobs = await db.select().from(windows).where(eq(windows.mint, mint)).orderBy(windows.startSec);
  expect(jobs).toHaveLength(2);
  expect(jobs[0]!.complete).toBe(true);
  expect(jobs[1]!.startSec).toBe(jobs[0]!.endSec);
  expect(await db.select().from(swaps).where(eq(swaps.mint, mint))).toHaveLength(1);
});
