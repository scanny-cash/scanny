import { createHmac } from "node:crypto";
import {
  loadRewardStanding,
  type RewardStanding,
} from "../services/rewardStanding";
import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));

import {
  CALL_STATUS_RECENT_LIMIT,
  buildCallStatusEmbed,
  formatCallStatusLine,
  summarizeCallStatus,
  winsInARowToQualify,
  type CallStatusCallInput,
} from "../services/callStatus";
import {
  CERTIFICATION_RULES,
  evaluateCallerCertification,
} from "../services/certificationEngine";
import { BOT_COLORS } from "../services/botPresentation";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const TRACKING_WINDOW_MS = 24 * HOUR;

function call(
  overrides: Partial<CallStatusCallInput> & { hoursAgo?: number } = {},
): CallStatusCallInput {
  const { hoursAgo = 48, ...rest } = overrides;
  return {
    symbol: "TEST",
    calledAt: new Date(NOW.getTime() - hoursAgo * HOUR),
    netReturnPct: 0,
    currentMultiplier: 1,
    athMultiplier: 1,
    entryMarketCapUsd: 100_000,
    athMarketCapUsd: 100_000,
    ...rest,
  };
}

function win(overrides: Parameters<typeof call>[0] = {}): CallStatusCallInput {
  return call({ athMultiplier: 2, athMarketCapUsd: 200_000, ...overrides });
}

function summarize(
  calls: CallStatusCallInput[],
  certificationStatus = "unqualified",
  recentCalls = calls,
  standing?: RewardStanding,
) {
  return summarizeCallStatus({
    certificationStatus,
    standing,
    evaluation: evaluateCallerCertification(calls, NOW.getTime()),
    recentCalls,
    liveTrackingWindowMs: TRACKING_WINDOW_MS,
    now: NOW,
  });
}

describe("winsInARowToQualify", () => {
  it("is zero once the gate is cleared", () => {
    expect(winsInARowToQualify(10, 6)).toBe(0);
    expect(winsInARowToQualify(25, 25)).toBe(0);
  });

  it("counts the calls still needed to reach the minimum", () => {
    expect(winsInARowToQualify(0, 0)).toBe(10);
    expect(winsInARowToQualify(7, 7)).toBe(3);
  });

  it("counts the wins needed to lift a low win rate", () => {
    // 10 calls, 5 wins: 6/11 = 54.5%, 7/12 = 58.3%, 8/13 = 61.5%.
    expect(winsInARowToQualify(10, 5)).toBe(3);
    // 4 calls, 0 wins: 6/10 = 60% exactly.
    expect(winsInARowToQualify(4, 0)).toBe(6);
    // 20 calls, 0 wins: 30/50 = 60% exactly.
    expect(winsInARowToQualify(20, 0)).toBe(30);
  });

  it("always lands on a result the certification engine would pass", () => {
    for (let total = 0; total <= 40; total += 1) {
      for (let wins = 0; wins <= total; wins += 1) {
        const extra = winsInARowToQualify(total, wins);
        const calls = [
          ...Array.from({ length: wins + extra }, () => win()),
          ...Array.from({ length: total - wins }, () => call()),
        ];
        expect(
          evaluateCallerCertification(calls).meetsAllAutomatedCriteria,
        ).toBe(true);
        if (extra > 0) {
          expect(
            evaluateCallerCertification(calls.slice(1))
              .meetsAllAutomatedCriteria,
          ).toBe(false);
        }
      }
    }
  });
});

describe("summarizeCallStatus", () => {
  it("reports an empty caller as not eligible", () => {
    const summary = summarize([]);

    expect(summary.verdict).toBe("not_eligible");
    expect(summary.totalCalls).toBe(0);
    expect(summary.recent).toEqual([]);
    expect(summary.recentWinRatePct).toBe(0);
    expect(summary.winsInARowToQualify).toBe(
      CERTIFICATION_RULES.MIN_QUALIFYING_CALLS,
    );
  });

  it("keeps only the newest ten calls, newest first", () => {
    const calls = Array.from({ length: 14 }, (_, index) =>
      call({ symbol: `T${index}`, hoursAgo: 30 + index }),
    );
    const summary = summarize(calls, "unqualified", [...calls].reverse());

    expect(summary.recent).toHaveLength(CALL_STATUS_RECENT_LIMIT);
    expect(summary.recent.map((entry) => entry.symbol)).toEqual([
      "T0",
      "T1",
      "T2",
      "T3",
      "T4",
      "T5",
      "T6",
      "T7",
      "T8",
      "T9",
    ]);
    expect(summary.totalCalls).toBe(14);
  });

  it("separates wins, calls still being tracked and misses", () => {
    const summary = summarize([
      win({ symbol: "WIN" }),
      call({ symbol: "FRESH", hoursAgo: 2 }),
      call({ symbol: "MISS", hoursAgo: 30 }),
      // Exactly on the 1.5x gate counts as a win.
      call({ symbol: "EDGE", athMarketCapUsd: 150_000, hoursAgo: 40 }),
      // Just under the gate does not.
      call({ symbol: "NEAR", athMarketCapUsd: 149_999, hoursAgo: 41 }),
    ]);
    const outcomes = Object.fromEntries(
      summary.recent.map((entry) => [entry.symbol, entry.outcome]),
    );

    expect(outcomes).toEqual({
      WIN: "win",
      FRESH: "tracking",
      MISS: "miss",
      EDGE: "win",
      NEAR: "miss",
    });
    expect(summary.recentWins).toBe(2);
    expect(summary.recentTracking).toBe(1);
    expect(summary.recentWinRatePct).toBe(40);
  });

  it("uses the market-cap peak, falling back to the stored multiplier", () => {
    const summary = summarize([
      call({
        symbol: "CAP",
        athMultiplier: 9,
        entryMarketCapUsd: 100_000,
        athMarketCapUsd: 120_000,
      }),
      call({
        symbol: "FALLBACK",
        athMultiplier: 3,
        entryMarketCapUsd: 0,
        athMarketCapUsd: 0,
        hoursAgo: 50,
      }),
    ]);

    expect(summary.recent[0]).toMatchObject({ symbol: "CAP", outcome: "miss" });
    expect(summary.recent[0]!.peakMultiplier).toBeCloseTo(1.2);
    expect(summary.recent[1]).toMatchObject({
      symbol: "FALLBACK",
      outcome: "win",
      peakMultiplier: 3,
    });
  });

  it("reports the last-ten win rate separately from the all-time one", () => {
    const oldMisses = Array.from({ length: 10 }, (_, index) =>
      call({ hoursAgo: 500 + index }),
    );
    const recentWins = Array.from({ length: 10 }, (_, index) =>
      win({ hoursAgo: 30 + index }),
    );
    const summary = summarize([...oldMisses, ...recentWins]);

    expect(summary.recentWinRatePct).toBe(100);
    expect(summary.allTimeWinRatePct).toBe(50);
    expect(summary.meetsCallCount).toBe(true);
    expect(summary.meetsWinRate).toBe(false);
    expect(summary.verdict).toBe("not_eligible");
    // 10/20 wins: 15/25 = 60%.
    expect(summary.winsInARowToQualify).toBe(5);
  });

  it("maps certification status to a verdict", () => {
    const qualifying = Array.from({ length: 10 }, () => win());

    expect(summarize(qualifying, "certified").verdict).toBe("unavailable");
    expect(summarize([], "certified").verdict).toBe("unavailable");
    expect(summarize(qualifying, "eligible").verdict).toBe("awaiting_approval");
    expect(summarize(qualifying, "unqualified").verdict).toBe(
      "awaiting_approval",
    );
    expect(summarize(qualifying, "revoked").verdict).toBe("revoked");
    expect(summarize([win()], "unqualified").verdict).toBe("not_eligible");
  });
});

describe("buildCallStatusEmbed", () => {
  function embedFor(
    calls: CallStatusCallInput[],
    certificationStatus = "unqualified",
    standing?: RewardStanding,
  ) {
    return buildCallStatusEmbed({
      displayName: "Alpha Caller",
      username: "alpha",
      certificationStatus,
      summary: summarize(calls, certificationStatus, calls, standing),
      now: NOW,
    });
  }

  it("omits invalid entries and unpriced expired calls from both rates and the qualification count", () => {
    const rows = [
      win({ symbol: "BAD", entryPriceUsd: 0 }),
      call({ symbol: "GAP", hoursAgo: 24, hasPricedCheckpoint: false }),
      win({ symbol: "PEAK", hasPricedCheckpoint: false }),
      call({ symbol: "MISS", hasPricedCheckpoint: true }),
      call({ symbol: "OPEN", hoursAgo: 23, hasPricedCheckpoint: false }),
    ];
    const summary = summarize(rows);
    expect(summary).toMatchObject({ totalCalls: 3, totalWins: 1, allTimeWinRatePct: 33.33,
      recentUnverified: 2, recentWinRatePct: 33.33, recentTracking: 1 });
    const embed = embedFor(rows);
    expect(embed.fields[1]!.value).toContain("$GAP** · Unverified");
    expect(embed.fields[1]!.value).toContain("$BAD** · Unverified");
    expect(embed.fields[0]!.value).toContain("Unverified calls excluded · 2");
    expect(embedFor(rows.slice(0, 2)).fields[1]!.value).toContain("No verified results");
  });

  it("tells a new caller how to start", () => {
    const embed = embedFor([]);

    expect(embed.title).toBe("Call Status — Alpha Caller (@alpha)");
    expect(embed.description).toContain("Not eligible for monetization yet");
    expect(embed.description).toContain("10 more calls");
    expect(embed.fields[0]!.value).toContain("Calls: **0 / 10**");
    expect(embed.fields[1]!.name).toBe("Last 10 calls");
    expect(embed.fields[1]!.value).toContain("No calls yet");
    expect(embed.color).toBe(BOT_COLORS.statusDefault);
    expect(embed.timestamp).toBe(NOW.toISOString());
  });

  it("spells out what is missing and the fastest way to qualify", () => {
    const embed = embedFor([
      win({ symbol: "AAA", hoursAgo: 30 }),
      call({ symbol: "BBB", hoursAgo: 31 }),
      call({ symbol: "CCC", hoursAgo: 32 }),
    ]);

    expect(embed.description).toContain("7 more calls");
    expect(embed.description).toContain("a 60% win rate (you are at 33.33%)");
    // 1/3 wins: 8/10 = 80% once the call minimum is reached.
    expect(embed.description).toContain("7 winning calls in a row");
    expect(embed.fields[0]!.value).toContain("▫️ Calls: **3 / 10**");
    expect(embed.fields[0]!.value).toContain(
      "▫️ Win rate: **33.33%** of 60% needed (1 of 3 calls won)",
    );
    expect(embed.fields[1]!.name).toBe("Last 3 calls");
    expect(embed.fields[1]!.value).toContain(
      "**1 win in 3 calls** · **33.33%** win rate",
    );
    expect(embed.fields[1]!.value).toContain(
      "✅ **$AAA** · 2.00x peak · now 1.00x · 1d ago",
    );
    expect(embed.fields[1]!.value).toContain("❌ **$BBB**");
  });

  it("uses singular wording for a single missing call", () => {
    const calls = Array.from({ length: 9 }, () => win());
    const embed = embedFor(calls);

    expect(embed.description).toContain("You still need 1 more call.");
    expect(embed.description).toContain("1 winning call in a row");
  });

  it("keeps certification separate from unavailable and paper-only standing", () => {
    const unavailable = embedFor([], "certified");
    expect(unavailable.description).toContain("can’t verify");
    expect(unavailable.color).toBe(BOT_COLORS.statusDefault);
    expect(embedFor([], "certified", { state: "paper" }).description).toContain(
      "Paper trades earn no SOL",
    );
  });

  it("respects suspension during recovery regardless of a perfect all-time win rate", () => {
    const calls = Array.from({ length: 15 }, () => win());
    for (const points of [-12, -10, -8, -0.000000001]) {
      const embed = embedFor(calls, "certified", {
        state: "ledger",
        points,
        suspended: true,
      });
      expect(embed.description).toContain("Monetization suspended");
      expect(embed.description).toContain(
        points.toFixed(9).replace(/0+$/, "").replace(/\.$/, "") + " points",
      );
      expect(embed.color).toBe(BOT_COLORS.pnlNegative);
    }
    const recovering = embedFor(calls, "certified", {
      state: "ledger",
      points: -2,
      suspended: false,
    });
    expect(recovering.description).toContain("Restoring points");
    expect(recovering.description).toContain("before you earn new rewards");
    expect(
      embedFor(calls, "revoked", {
        state: "ledger",
        points: 0,
        suspended: false,
      }).description,
    ).toContain("revoked");
  });

  it("confirms a monetized caller", () => {
    const calls = Array.from({ length: 12 }, (_, index) =>
      win({ hoursAgo: 30 + index }),
    );
    const embed = embedFor(calls, "certified", {
      state: "ledger",
      points: 0,
      suspended: false,
    });

    expect(embed.description).toContain("Monetization active");
    expect(embed.description).not.toContain("Not eligible");
    expect(embed.color).toBe(BOT_COLORS.statusCertified);
    expect(embed.fields[0]!.value).toContain("✅ Calls: **12 / 10**");
    expect(embed.fields[0]!.value).toContain("✅ Win rate: **100%**");
    expect(embed.fields[1]!.name).toBe("Last 10 calls");
    expect(embed.fields[1]!.value).toContain(
      "**10 wins in 10 calls** · **100%** win rate",
    );
  });

  it("does not promise automatic monetization to a revoked caller", () => {
    const calls = Array.from({ length: 10 }, () => win());
    const embed = embedFor(calls, "revoked");

    expect(embed.description).toContain("Monetization was revoked");
    expect(embed.description).not.toContain("Monetization active");
    expect(embed.description).not.toContain("winning call");
  });

  it("flags a qualifying caller who is waiting on approval", () => {
    const calls = Array.from({ length: 10 }, () => win());
    const embed = embedFor(calls, "eligible");

    expect(embed.description).toContain("You meet the requirements");
    expect(embed.color).toBe(BOT_COLORS.statusEligible);
  });

  it("notes calls that can still become wins", () => {
    const embed = embedFor([call({ symbol: "NEW", hoursAgo: 1 })]);

    expect(embed.fields[1]!.value).toContain("1 still tracking");
    expect(embed.fields[1]!.value).toContain("⏳ **$NEW**");
    expect(embed.fields[1]!.value).toContain("1h ago");
  });

  it("explains that eligibility is all-time, not the last ten", () => {
    const embed = embedFor([win()]);

    expect(embed.footerText).toContain("1.5x");
    expect(embed.footerText).toContain("Unverified calls do not affect your win rate");
  });

  it("stays inside Discord's embed field limit with hostile symbols", () => {
    const calls = Array.from({ length: 10 }, (_, index) =>
      win({ symbol: "X".repeat(400), hoursAgo: 30 + index }),
    );
    const embed = embedFor(calls);

    for (const field of embed.fields) {
      expect(field.value.length).toBeLessThanOrEqual(1024);
      expect(field.value.length).toBeGreaterThan(0);
    }
    expect(embed.fields[1]!.value.split("\n")).toHaveLength(11);
  });
});

describe("formatCallStatusLine", () => {
  const base = {
    outcome: "win" as const,
    peakMultiplier: 2,
    currentMultiplier: 1.5,
    ageMs: 5 * 60 * 1000,
  };

  it("strips formatting characters and mentions from token symbols", () => {
    const line = formatCallStatusLine({
      ...base,
      symbol: "$**@everyone** `x`\n[link](http://a)",
    });

    // Stripped to "everyonexlinkhttp://a", then cut to 14 characters.
    expect(line).toBe(
      "✅ **$everyonexlinkh…** · 2.00x peak · now 1.50x · 5m ago",
    );
  });

  it("falls back to a placeholder for an empty symbol", () => {
    expect(formatCallStatusLine({ ...base, symbol: " * " })).toContain(
      "**$?**",
    );
  });

  it("shows a dash when a multiplier is not a number", () => {
    const line = formatCallStatusLine({
      ...base,
      symbol: "NAN",
      peakMultiplier: Number.NaN,
      currentMultiplier: Number.POSITIVE_INFINITY,
    });

    expect(line).toContain("— peak · now —");
  });

  it("formats ages in minutes, hours and days", () => {
    expect(formatCallStatusLine({ ...base, symbol: "A", ageMs: 0 })).toContain(
      "0m ago",
    );
    expect(
      formatCallStatusLine({ ...base, symbol: "A", ageMs: 3 * HOUR }),
    ).toContain("3h ago");
    expect(
      formatCallStatusLine({ ...base, symbol: "A", ageMs: 49 * HOUR }),
    ).toContain("2d ago");
  });
});

describe("private ledger lookup", () => {
  const env = {
    PRIVATE_TRADER_WEBHOOK_URL: "https://desk.invalid/signals",
    PRIVATE_TRADER_WEBHOOK_SECRET: "x".repeat(32),
  };
  it("signs the root caller ID and returns only the standing", async () => {
    const send = vi.fn().mockResolvedValue(
      Response.json({
        state: "ledger",
        callerId: 42,
        points: -8,
        suspended: true,
        calculatedMs: Date.now(),
        wallet: "excluded",
      }),
    );
    expect(await loadRewardStanding(42, env, send)).toEqual({
      state: "ledger",
      points: -8,
      suspended: true,
    });
    const [url, options] = send.mock.calls[0]!;
    expect(url.href).toBe("https://desk.invalid/reward-standing");
    expect(options.redirect).toBe("error");
    expect(JSON.parse(options.body)).toEqual({ callerId: 42 });
    const stamp = options.headers["X-Scanny-Timestamp"];
    expect(options.headers["X-Scanny-Signature"]).toBe(
      createHmac("sha256", env.PRIVATE_TRADER_WEBHOOK_SECRET)
        .update(stamp + ".reward-standing:" + options.body)
        .digest("hex"),
    );
  });

  it("returns unavailable for wrong identities, bad responses, stale data and service errors", async () => {
    const valid = {
      state: "ledger",
      callerId: 42,
      points: 0,
      suspended: false,
      calculatedMs: Date.now(),
    };
    for (const patch of [
      { callerId: 7 },
      { points: 1 },
      { points: -10 },
      { suspended: true },
      { points: "0" },
      { calculatedMs: Date.now() - 901000 },
      { calculatedMs: Date.now() + 60000 },
      { state: "bogus" },
    ]) {
      expect(
        await loadRewardStanding(
          42,
          env,
          vi.fn().mockResolvedValue(Response.json({ ...valid, ...patch })),
        ),
      ).toBeNull();
    }
    expect(
      await loadRewardStanding(
        42,
        env,
        vi.fn().mockRejectedValue(new Error("timeout")),
      ),
    ).toBeNull();
    expect(
      await loadRewardStanding(
        42,
        env,
        vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
      ),
    ).toBeNull();
    expect(await loadRewardStanding(42, {}, vi.fn())).toBeNull();
    expect(
      await loadRewardStanding(
        42,
        env,
        vi
          .fn()
          .mockResolvedValue(Response.json({ state: "paper", callerId: 42 })),
      ),
    ).toEqual({ state: "paper" });
  });
});
