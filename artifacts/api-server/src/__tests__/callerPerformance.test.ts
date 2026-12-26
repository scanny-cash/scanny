import { describe, expect, it, vi } from "vitest";
import { buildPerformance, loadPilotExport } from "../services/callerPerformance";

vi.mock("@workspace/db", () => ({ db: {} }));
const now = Date.now();
const call = { id: 11, mint: "token", athMultiplier: 1.6, currentMultiplier: 1.1, netReturnPct: 10 };
const person = { callerId: 1, displayName: "Test", username: "test", groups: 2, history: [call] };
const trade = { call_id: 11, mint: "token", state: "closed" as const,
  current_value_lamports: "123", updated_at: new Date(now).toISOString(), exit_reason: null };
const buy = { call_id: 11, signature: "b", side: "buy" as const, token_delta: "9007199254740993",
  sol_delta: "-100", settled_at: trade.updated_at };
const sell = { ...buy, signature: "s", side: "sell" as const, token_delta: "-9007199254740993", sol_delta: "150" };
const pilot = { trades: [trade], attempts: [buy, { ...sell, signature: "retry", token_delta: null, sol_delta: "-2" }, sell] };

describe("caller performance", () => {
  it("uses net wallet changes once, ignores other callers of the same token and keeps untraded users", () => {
    const result = buildPerformance([person, { ...person, callerId: 2, history: [{ ...call, id: 12, invalidEntry: true }] },
      { ...person, callerId: 3, history: [] }], new Map([[1, { state: "ledger", points: -2, suspended: false }],
        [2, { state: "ledger", points: -12, suspended: true }]]), pilot, now);
    expect(result.callers).toMatchObject([
      { status: "recovering", hits: 1, calls: 1, trades: { closed: 1, wins: 1, realizedLamports: "48" } },
      { status: "suspended", hits: 0, calls: 0, trades: { closed: 0, wins: 0 } },
      { status: "unavailable", calls: 0, trades: { closed: 0 } },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/signature|token_delta|mint|retry/);
    expect(buildPerformance([person], new Map(), { ...pilot, trades: [{ ...trade, mint: "other" }] })
      .callers[0]?.trades?.closed).toBe(0);
  });
  it("separates negative realized results, open marks, stale quotes and pending orders", () => {
    const read = (state: "open" | "selling" | "buying" | "uncertain", age = 0) =>
      buildPerformance([person], new Map(), { trades: [{ ...trade, state }], attempts: [buy] }, now + age).callers[0]?.trades;
    expect(read("open")).toMatchObject({ closed: 0, open: 1, estimatedLamports: "23", realizedLamports: "0" });
    expect(read("open", 90001)?.estimatedLamports).toBeNull();
    expect(read("selling")?.estimatedLamports).toBeNull();
    expect(read("buying")?.pending).toBe(1);
    expect(read("uncertain")?.pending).toBe(1);
    expect(buildPerformance([person], new Map(), { trades: [trade], attempts: [buy, { ...sell, sol_delta: "88" }] })
      .callers[0]?.trades).toMatchObject({ closed: 1, wins: 0, realizedLamports: "-12" });
  });
  it("does not report zero performance for missing, duplicate or incomplete receipts", () => {
    for (const data of [null, { ...pilot, attempts: [buy] }, { ...pilot, attempts: [buy, buy, sell] },
      { ...pilot, trades: [trade, trade] }, { ...pilot, attempts: [buy, { ...sell, token_delta: "-9007199254740992" }] }]) {
      expect(buildPerformance([person], new Map(), data)).toMatchObject({ tradesAvailable: false, callers: [{ trades: null }] });
    }
  });
  it("derives only the private HTTPS export endpoint and strips unneeded fields", async () => {
    const env = { TRADING_DATASET_EXPORT_TOKEN: "x".repeat(32), PRIVATE_TRADER_WEBHOOK_URL: "https://trader.invalid/signals" };
    const remote = vi.fn(async () => Response.json({ ...pilot, events: ["hidden"] }));
    expect(await loadPilotExport(env, remote)).toEqual(pilot);
    expect(remote).toHaveBeenCalledWith(new URL("https://trader.invalid/pilot-export?after=9007199254740991"),
      expect.objectContaining({ redirect: "error", cache: "no-store" }));
    for (const raw of ["http://desk.invalid/signals", "https://u@desk.invalid/signals", "https://desk.invalid/signals?bad"]) {
      expect(await loadPilotExport({ ...env, PRIVATE_TRADER_WEBHOOK_URL: raw }, remote)).toBeNull();
    }
    expect(remote).toHaveBeenCalledTimes(1);
    expect(await loadPilotExport(env, async () => Response.json({}))).toBeNull();
  });
});
