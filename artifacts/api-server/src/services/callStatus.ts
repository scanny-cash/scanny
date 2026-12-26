/**
 * /callstatus — a caller's own monetization check.
 *
 * Shows the last calls a caller made in the current server or chat, the win rate over
 * them, and where the caller stands against the monetization gate. Everything
 * in this file is pure so the wording and the maths can be tested without a
 * database or a bot connection.
 *
 * A "win" is the same thing the certification engine counts as a hit: the
 * call's market cap peaked at or above the 1.5x gate after the call.
 */

import {
  CERTIFICATION_RULES,
  callPeakMultiplier,
  isNetPositiveCall,
  isUnverifiedCall,
  type CallMetricInput,
  type CallerCertificationEvaluation,
} from "./certificationEngine";
import {
  BOT_COLORS,
  formatMultiplier,
} from "./botPresentation";
import type { RewardStanding } from "./rewardStanding";
import type { ScannerEmbedPayload } from "./solanaScanner";

export const CALL_STATUS_RECENT_LIMIT = 10;

/** Discord rejects an embed field value longer than this. */
const EMBED_FIELD_VALUE_LIMIT = 1024;
const SYMBOL_DISPLAY_LIMIT = 14;

export interface CallStatusCallInput extends CallMetricInput {
  symbol: string;
  calledAt: Date;
}

export type CallStatusOutcome = "win" | "tracking" | "miss" | "unverified";

export interface CallStatusCallLine {
  symbol: string;
  outcome: CallStatusOutcome;
  peakMultiplier: number;
  currentMultiplier: number;
  ageMs: number;
}

export type MonetizationVerdict =
  | "monetized"
  | "suspended"
  | "recovering"
  | "unavailable"
  | "paper"
  | "awaiting_approval"
  | "revoked"
  | "not_eligible";

const verdictColors: Record<MonetizationVerdict, number> = {
  monetized: BOT_COLORS.statusCertified,
  suspended: BOT_COLORS.pnlNegative,
  recovering: BOT_COLORS.statusEligible,
  unavailable: BOT_COLORS.statusDefault,
  paper: BOT_COLORS.statusDefault,
  awaiting_approval: BOT_COLORS.statusEligible,
  revoked: BOT_COLORS.statusDefault,
  not_eligible: BOT_COLORS.statusDefault,
};

export interface CallStatusSummary {
  verdict: MonetizationVerdict;
  points: number | null;
  /** All-time numbers in this server determine certification only. */
  totalCalls: number;
  totalWins: number;
  allTimeWinRatePct: number;
  meetsCallCount: boolean;
  meetsWinRate: boolean;
  /**
   * Fewest further calls, every one a win, that would clear the gate.
   * 0 when the gate is already cleared.
   */
  winsInARowToQualify: number;
  /** Newest first, at most CALL_STATUS_RECENT_LIMIT entries. */
  recent: CallStatusCallLine[];
  recentWins: number;
  /** Recent calls young enough that the tracker can still turn them into wins. */
  recentTracking: number;
  recentUnverified: number;
  unverifiedCalls: number;
  recentWinRatePct: number;
}

function winRatePct(wins: number, total: number): number {
  return total > 0 ? Number(((wins / total) * 100).toFixed(2)) : 0;
}

/**
 * How many more calls, all of them wins, a caller needs before the engine
 * would pass them. Uses the engine's own rounding so the two never disagree.
 */
export function winsInARowToQualify(totalCalls: number, wins: number): number {
  const total = Math.max(0, Math.floor(totalCalls));
  const won = Math.min(total, Math.max(0, Math.floor(wins)));
  // A streak of pure wins always converges; the bound only guards the loop.
  const limit = total * 2 + CERTIFICATION_RULES.MIN_QUALIFYING_CALLS;
  for (let extra = 0; extra <= limit; extra += 1) {
    const nextTotal = total + extra;
    if (
      nextTotal >= CERTIFICATION_RULES.MIN_QUALIFYING_CALLS &&
      winRatePct(won + extra, nextTotal) >= CERTIFICATION_RULES.MIN_HIT_RATE_PCT
    ) {
      return extra;
    }
  }
  return limit;
}

export function resolveVerdict(
  certificationStatus: string,
  meetsAllAutomatedCriteria: boolean,
  standing?: RewardStanding | null,
): MonetizationVerdict {
  if (certificationStatus === "certified") {
    if (!standing) return "unavailable";
    if (standing.state === "paper") return "paper";
    if (standing.suspended || standing.points <= -10) return "suspended";
    return standing.points < 0 ? "recovering" : "monetized";
  }
  if (certificationStatus === "revoked") return "revoked";
  if (certificationStatus === "eligible" || meetsAllAutomatedCriteria) {
    return "awaiting_approval";
  }
  return "not_eligible";
}

export function summarizeCallStatus(input: {
  certificationStatus: string;
  standing?: RewardStanding | null;
  evaluation: Pick<
    CallerCertificationEvaluation,
    | "unverifiedCallsCount"
    | "totalCallsCount"
    | "positiveCallsCount"
    | "hitRatePct"
    | "meetsCallCount"
    | "meetsHitRate"
    | "meetsAllAutomatedCriteria"
  >;
  /** The caller's most recent calls in this server, in any order. */
  recentCalls: CallStatusCallInput[];
  /** How long after a call the tracker keeps refreshing its peak. */
  liveTrackingWindowMs: number;
  now?: Date;
}): CallStatusSummary {
  const nowMs = (input.now ?? new Date()).getTime();
  const recent = [...input.recentCalls]
    .sort((a, b) => b.calledAt.getTime() - a.calledAt.getTime())
    .slice(0, CALL_STATUS_RECENT_LIMIT)
    .map((call): CallStatusCallLine => {
      const ageMs = Math.max(0, nowMs - call.calledAt.getTime());
      const won = isNetPositiveCall(call);
      return {
        symbol: call.symbol,
        outcome: isUnverifiedCall(call, nowMs, input.liveTrackingWindowMs)
          ? "unverified"
          : won
          ? "win"
          : ageMs < input.liveTrackingWindowMs
            ? "tracking"
            : "miss",
        peakMultiplier: callPeakMultiplier(call),
        currentMultiplier: call.currentMultiplier,
        ageMs,
      };
    });
  const recentWins = recent.filter((call) => call.outcome === "win").length;
  const recentUnverified = recent.filter(call => call.outcome === "unverified").length;
  const { evaluation } = input;

  return {
    verdict: resolveVerdict(
      input.certificationStatus,
      evaluation.meetsAllAutomatedCriteria,
      input.standing,
    ),
    points:
      input.certificationStatus === "certified" &&
      input.standing?.state === "ledger"
        ? input.standing.points
        : null,
    totalCalls: evaluation.totalCallsCount,
    totalWins: evaluation.positiveCallsCount,
    allTimeWinRatePct: evaluation.hitRatePct,
    meetsCallCount: evaluation.meetsCallCount,
    meetsWinRate: evaluation.meetsHitRate,
    winsInARowToQualify: winsInARowToQualify(
      evaluation.totalCallsCount,
      evaluation.positiveCallsCount,
    ),
    recent,
    recentWins,
    recentTracking: recent.filter((call) => call.outcome === "tracking").length,
    recentUnverified,
    unverifiedCalls: evaluation.unverifiedCallsCount ?? 0,
    recentWinRatePct: winRatePct(recentWins, recent.length - recentUnverified),
  };
}

function formatPct(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(2)}%`;
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

function formatShortAge(ageMs: number): string {
  const minutes = Math.floor(Math.max(0, ageMs) / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Token symbols are user-controlled text; keep them from breaking the layout. */
function displaySymbol(symbol: string): string {
  const cleaned = symbol
    .replace(/[\s*_~`|>\[\]()\\@#<]/g, "")
    .replace(/^\$+/, "");
  const chars = Array.from(cleaned || "?");
  return chars.length > SYMBOL_DISPLAY_LIMIT
    ? `${chars.slice(0, SYMBOL_DISPLAY_LIMIT).join("")}…`
    : chars.join("");
}

function safeMultiplier(value: number): string {
  return Number.isFinite(value) ? formatMultiplier(value) : "—";
}

const OUTCOME_MARKS: Record<CallStatusOutcome, string> = {
  win: "✅",
  tracking: "⏳",
  miss: "❌",
  unverified: "⚪",
};

export function formatCallStatusLine(call: CallStatusCallLine): string {
  if (call.outcome === "unverified") {
    return `⚪ **$${displaySymbol(call.symbol)}** · Unverified · ${formatShortAge(call.ageMs)}`;
  }
  return `${OUTCOME_MARKS[call.outcome]} **$${displaySymbol(call.symbol)}** · ${safeMultiplier(call.peakMultiplier)} peak · now ${safeMultiplier(call.currentMultiplier)} · ${formatShortAge(call.ageMs)}`;
}

function buildVerdictDescription(summary: CallStatusSummary): string {
  const gate = `${CERTIFICATION_RULES.MIN_QUALIFYING_CALLS} calls with a ${CERTIFICATION_RULES.MIN_HIT_RATE_PCT}% win rate`;
  if (summary.verdict === "monetized") {
    return "✅ **Monetization active · 0 points.** Only accepted, closed trades count toward rewards.";
  }
  if (summary.verdict === "unavailable") {
    return "⚪ **Certified.** We can’t verify your current reward standing. Try again later.";
  }
  if (summary.verdict === "paper") {
    return "⚪ **Certified · Paper trading.** Paper trades earn no SOL and never change your points.";
  }
  if (summary.verdict === "suspended" || summary.verdict === "recovering") {
    const balance = (summary.points ?? 0).toLocaleString("en-US", {
      maximumFractionDigits: 9,
      useGrouping: false,
    });
    const status =
      summary.verdict === "suspended"
        ? "🔴 **Monetization suspended.**"
        : "🟡 **Restoring points.** Suspension starts at −10 points.";
    return `${status} Your balance is **${balance} points**. Your share of profits from accepted trades restores points to zero before you earn new rewards.`;
  }
  if (summary.verdict === "revoked") {
    return "⛔ **Monetization was revoked.** New calls will not restore it automatically — an admin has to review it.";
  }
  if (summary.verdict === "awaiting_approval") {
    return `🟡 **You meet the requirements** (${gate}). Certification is waiting on admin approval.`;
  }

  const missing: string[] = [];
  if (!summary.meetsCallCount) {
    missing.push(
      `${plural(CERTIFICATION_RULES.MIN_QUALIFYING_CALLS - summary.totalCalls, "more call")}`,
    );
  }
  if (!summary.meetsWinRate) {
    missing.push(
      `a ${CERTIFICATION_RULES.MIN_HIT_RATE_PCT}% win rate (you are at ${formatPct(summary.allTimeWinRatePct)})`,
    );
  }
  const need =
    missing.length > 0 ? ` You still need ${missing.join(" and ")}.` : "";
  const streak =
    summary.winsInARowToQualify > 0
      ? ` The fastest path is ${plural(summary.winsInARowToQualify, "winning call")} in a row.`
      : "";
  return `❌ **Not eligible for monetization yet.**${need}${streak}`;
}

function check(met: boolean): string {
  return met ? "✅" : "▫️";
}

function fitFieldValue(lines: string[]): string {
  const kept: string[] = [];
  let length = 0;
  for (const line of lines) {
    const next = length + line.length + (kept.length > 0 ? 1 : 0);
    if (next > EMBED_FIELD_VALUE_LIMIT) break;
    kept.push(line);
    length = next;
  }
  return kept.join("\n");
}

export function buildCallStatusEmbed(input: {
  displayName: string;
  username: string;
  certificationStatus: string;
  summary: CallStatusSummary;
  now?: Date;
}): ScannerEmbedPayload {
  const { summary } = input;
  const minMultiplier = CERTIFICATION_RULES.MIN_NET_POSITIVE_MULTIPLIER;

  const recentHeading =
    summary.recent.length === 0
      ? "Last 10 calls"
      : summary.recent.length < CALL_STATUS_RECENT_LIMIT
        ? `Last ${plural(summary.recent.length, "call")}`
        : `Last ${CALL_STATUS_RECENT_LIMIT} calls`;
  const recentSummary =
    summary.recent.length === 0
      ? "No calls yet. Paste a Solana CA or use `/scan <mint>` to make your first call."
      : summary.recentUnverified === summary.recent.length
        ? "No verified results yet."
        : `**${plural(summary.recentWins, "win")} in ${plural(summary.recent.length - summary.recentUnverified, "call")}** · **${formatPct(summary.recentWinRatePct)}** win rate${
          summary.recentTracking > 0
            ? ` · ${summary.recentTracking} still tracking`
            : ""
        }`;

  return {
    title: `Call Status — ${input.displayName} (@${input.username})`,
    url: "",
    description: buildVerdictDescription(summary),
    color: verdictColors[summary.verdict],
    fields: [
      {
        name: "Certification requirements (all-time)",
        value: [
          `${check(summary.meetsCallCount)} Calls: **${summary.totalCalls} / ${CERTIFICATION_RULES.MIN_QUALIFYING_CALLS}**`,
          `${check(summary.meetsWinRate)} Win rate: **${formatPct(summary.allTimeWinRatePct)}** of ${CERTIFICATION_RULES.MIN_HIT_RATE_PCT}% needed (${summary.totalWins} of ${plural(summary.totalCalls, "call")} won)`,
          ...(summary.unverifiedCalls ? [`⚪ Unverified calls excluded · ${summary.unverifiedCalls}`] : []),
        ].join("\n"),
        inline: false,
      },
      {
        name: recentHeading,
        value: fitFieldValue([
          recentSummary,
          ...summary.recent.map(formatCallStatusLine),
        ]),
        inline: false,
      },
    ],
    footerText: `A win is a call whose market cap peaked at ${minMultiplier}x or more after you called it. Unverified calls do not affect your win rate or qualification. Only accepted trades affect points.`,
    timestamp: (input.now ?? new Date()).toISOString(),
  };
}
