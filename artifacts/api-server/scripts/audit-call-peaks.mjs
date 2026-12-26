// Read-only. Accept only a local JSON array of call IDs and public market fields.
// No database, signer, user details, provider keys or chat transport required.
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { tradedPoolMinutes } from "../src/services/geckoMarket.ts";

if (!process.argv[2]) throw new Error("Pass the path to a JSON array of calls");
const calls = JSON.parse(await readFile(process.argv[2], "utf8"));
if (!Array.isArray(calls) || !calls.length) throw new Error("Expected an array of calls");
const asOf = Date.now();
let next = 0;

async function pacedFetch(url, opts) {
  for (let attempt = 0; ; attempt++) {
    await sleep(Math.max(0, next - Date.now()));
    next = Date.now() + 13_000;
    const response = await fetch(url, { ...opts, signal: AbortSignal.timeout(8000) });
    if (response.status !== 429) return response;
    const wait = Number(response.headers.get("retry-after"));
    next = Date.now() + (Number.isFinite(wait) && wait > 60 ? wait : 60) * 1000;
    if (attempt === 2 || wait > 120) return response;
    await response.body?.cancel();
  }
}

for (const call of calls) {
  const { id, mint, pool, calledAt, entryPriceUsd } = call;
  const start = Date.parse(calledAt);
  const end = Math.min(asOf, start + 86_400_000);
  const result = { id, calledAt, entryPriceUsd, asOf: new Date(asOf).toISOString() };
  try {
    if (!(Number.isFinite(entryPriceUsd) && entryPriceUsd > 0)) throw new Error("No entry price");
    const candles = await tradedPoolMinutes(mint, pool, start, end, pacedFetch);
    const best = candles.reduce((p, c) => !p || c.highUsd > p.highUsd ? c : p, null);
    const first = candles.find(c => c.highUsd >= 1.5 * entryPriceUsd);
    Object.assign(result, {
      tradedMinutes: candles.length, highUsd: best?.highUsd ?? null,
      highMinute: best ? new Date(best.startSec * 1000).toISOString() : null,
      highMinuteVolumeUsd: best?.volumeUsd ?? null,
      highPriceMultiple: best ? best.highUsd / entryPriceUsd : null,
      firstCrossingMinute: first ? new Date(first.startSec * 1000).toISOString() : null,
      evidence: first ? "price_crossed" : best ? "crossing_not_observed" : "unknown",
    });
  } catch (error) {
    Object.assign(result, { evidence: "unknown", error: error.message });
  }
  console.log(JSON.stringify(result));
}
