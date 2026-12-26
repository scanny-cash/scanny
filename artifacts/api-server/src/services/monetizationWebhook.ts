/**
 * Private Team Discord Webhook for Monetization Picks
 * ===================================================
 * Delivers two filtered alerts to the private team Discord channel:
 *   1) Newly monetized (`certified`) callers (auto-certified or manual admin approval)
 *   2) Real-time coin calls dropped by monetized (`certified`) callers
 *
 * Configured via Railway environment variables (never hardcoded in git):
 *   - TEAM_MONETIZATION_WEBHOOK_URL   (default destination for both feeds)
 *   - MONETIZED_CALLERS_WEBHOOK_URL   (optional override for caller alerts)
 *   - MONETIZED_CALLS_WEBHOOK_URL     (optional override for coin call alerts)
 *
 * Follows the same security posture as calloutWebhook.ts: strict Discord
 * webhook URL validation, no redirects, bounded timeout, neutralized mentions,
 * and never logging the webhook URL/token or response body.
 */

import { escapeMarkdown } from "discord.js";
import type { GroupCaller } from "./callerGroupService";
import type { CallerCertificationEvaluation } from "./certificationEngine";
import type { LiveTokenAnalytics } from "./solanaScanner";

/** Strict Discord webhook URL validator — rejects arbitrary hosts, ports, queries, or creds. */
export function validateDiscordWebhookUrl(
  value: string | undefined,
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (
      url.protocol !== "https:" ||
      !["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"].includes(
        url.hostname,
      ) ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{20,200}\/?$/.test(
        url.pathname,
      )
    ) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

export type MonetizationTrigger =
  | "auto_certify"
  | "manual_approve"
  | "manual_exception";

export interface MonetizedCallerWebhookEvent {
  caller: Pick<
    GroupCaller,
    | "id"
    | "callerId"
    | "discordUserId"
    | "username"
    | "displayName"
    | "guildId"
    | "payoutWallet"
    | "certifiedBy"
  >;
  evaluation?: CallerCertificationEvaluation | null;
  trigger?: MonetizationTrigger;
}

export interface MonetizedCallWebhookEvent {
  callId: number;
  isFirstCall: boolean;
  guildId: string;
  channelId: string;
  caller: Pick<
    GroupCaller,
    "id" | "discordUserId" | "username" | "displayName" | "certificationStatus"
  >;
  evaluation?: CallerCertificationEvaluation | null;
  scan: Pick<
    LiveTokenAnalytics,
    | "mint"
    | "name"
    | "symbol"
    | "priceUsd"
    | "marketCapUsd"
    | "liquidityUsd"
    | "volume5mUsd"
    | "volume24hUsd"
    | "top10HolderPct"
    | "riskLevel"
    | "riskScore"
    | "riskFlags"
  > & Partial<Pick<LiveTokenAnalytics,
    "mintAuthorityRevoked" | "freezeAuthorityRevoked" | "solanaTrackerMetrics">>;
}

/** Coarse, deterministic team triage. Strategy weights and execution remain private. */
export function teamCallQuality(event: MonetizedCallWebhookEvent): {
  score: number; tier: "SKIP" | "0.5×" | "1×" | "2×"; reasons: string[]
} {
  const scan = event.scan;
  const reasons: string[] = [];
  const metric = scan.solanaTrackerMetrics;
  if (scan.mintAuthorityRevoked !== true) reasons.push("Mint authority not proven revoked");
  if (scan.freezeAuthorityRevoked !== true) reasons.push("Freeze authority not proven revoked");
  if (!Number.isFinite(scan.liquidityUsd) || scan.liquidityUsd < 20_000) reasons.push("Liquidity below $20K");
  if (scan.liquidityUsd <= 0 || !Number.isFinite(scan.marketCapUsd) || scan.marketCapUsd / scan.liquidityUsd > 10) reasons.push("Mcap/liquidity above 10");
  if (scan.top10HolderPct === null || !Number.isFinite(scan.top10HolderPct) || scan.top10HolderPct > 35) reasons.push("Top 10 concentration unknown or high");
  for (const [name, value, maximum] of [
    ["Bundler", metric?.bundlers.percentage, 20],
    ["Sniper", metric?.snipers.percentage, 15],
    ["Dev", metric?.devPercentage, 10],
  ] as const) {
    if (value === null || value === undefined || !Number.isFinite(value) || value > maximum) {
      reasons.push(`${name} concentration unknown or high`);
    }
  }
  const risk = scan.riskScore;
  const score = risk === null || !Number.isFinite(risk) ? 0 :
    Math.max(0, Math.min(100, Math.round(100 - risk)));
  return { score, tier: reasons.length ? "SKIP" : score >= 75 ? "2×" : score >= 55 ? "1×" : "0.5×", reasons };
}

export interface TeamWebhookOptions {
  url?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  warn?: (message: string) => void;
}

function safeField(value: unknown, limit = 300): string {
  return (
    escapeMarkdown(
      String(value ?? "Unknown")
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/@/g, "＠")
        .replace(/</g, "‹")
        .replace(/>/g, "›"),
    ).slice(0, limit) || "Unknown"
  );
}

function formatCompactUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) {
    return "N/A";
  }
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value === 0) return "$0";
  return `$${value.toPrecision(3)}`;
}

function platformLabel(discordUserId: string, guildId: string): string {
  if (discordUserId.startsWith("telegram:") || guildId.startsWith("telegram:")) {
    return "Telegram";
  }
  return "Discord";
}

function triggerLabel(
  trigger: MonetizationTrigger | undefined,
  certifiedBy: string | null | undefined,
): string {
  if (trigger === "manual_exception") return "Manual exception";
  if (trigger === "manual_approve") return "Manual admin approval";
  if (trigger === "auto_certify" || certifiedBy === "system:auto-certify") {
    return "Auto-certified (10 calls · ≥60% · ≥1.5×)";
  }
  return "Monetized";
}

export function buildMonetizedCallerWebhookPayload(
  event: MonetizedCallerWebhookEvent,
) {
  const { caller, evaluation } = event;
  const platform = platformLabel(caller.discordUserId, caller.guildId);
  const name = safeField(caller.displayName || caller.username, 120);
  const handle = safeField(caller.username, 80);

  const fields = [
    {
      name: "Caller",
      value: `${name} (${handle})`,
      inline: true,
    },
    {
      name: "Source",
      value: `${platform} · ${safeField(caller.guildId, 80)}`,
      inline: true,
    },
    {
      name: "Trigger",
      value: triggerLabel(event.trigger, caller.certifiedBy),
      inline: true,
    },
  ];

  if (evaluation) {
    fields.push(
      {
        name: "Calls",
        value: `${evaluation.positiveCallsCount}/${evaluation.totalCallsCount} hits`,
        inline: true,
      },
      {
        name: "Hit Rate (≥1.5×)",
        value: `${evaluation.hitRatePct.toFixed(1)}%`,
        inline: true,
      },
      {
        name: "Avg / Best ATH",
        value: `${evaluation.avgAthMultiplier.toFixed(2)}× / ${evaluation.bestAthMultiplier.toFixed(2)}×`,
        inline: true,
      },
    );
  }

  fields.push({
    name: "Payout Wallet",
    value: caller.payoutWallet ? "On file" : "Not set yet",
    inline: true,
  });

  return {
    allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
    embeds: [
      {
        title: `Caller Monetized · ${name}`,
        color: 0x38ff9c,
        fields,
        footer: { text: `Scanny · Profile #${caller.id}` },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export function buildMonetizedCallWebhookPayload(
  event: MonetizedCallWebhookEvent,
) {
  const { caller, evaluation, scan } = event;
  const platform = platformLabel(caller.discordUserId, event.guildId);
  const symbol = safeField(scan.symbol, 40);
  const tokenName = safeField(scan.name, 120);
  const callerName = safeField(caller.displayName || caller.username, 120);
  const callerHandle = safeField(caller.username, 80);
  const mint = safeField(scan.mint, 80);
  const quality = teamCallQuality(event);

  const riskLower = (scan.riskLevel ?? "medium").toLowerCase();
  const color =
    riskLower === "critical" || riskLower === "high"
      ? 0xf59e0b
      : 0x00e5ff;

  const riskText =
    scan.riskScore !== null && scan.riskScore !== undefined
      ? `${safeField(scan.riskLevel, 20).toUpperCase()} (${scan.riskScore})`
      : safeField(scan.riskLevel, 20).toUpperCase();

  const callerStats = evaluation
    ? `${evaluation.hitRatePct.toFixed(1)}% · ${evaluation.totalCallsCount} calls · ${evaluation.avgAthMultiplier.toFixed(2)}× avg`
    : "Certified caller";

  const encodedMint = encodeURIComponent(scan.mint);
  const links = [
    `[Axiom](https://axiom.trade/meme/${encodedMint})`,
    `[Photon](https://photon-sol.tinyastro.io/en/lp/${encodedMint})`,
    `[Trojan](https://trojan.com/terminal?token=${encodedMint})`,
    `[GMGN](https://gmgn.ai/sol/token/${encodedMint})`,
    `[GeckoTerminal](https://www.geckoterminal.com/solana/tokens/${encodedMint})`,
    `[Solscan](https://solscan.io/token/${encodedMint})`,
    `[RugCheck](https://rugcheck.xyz/tokens/${encodedMint})`,
  ].join(" · ");

  const fields = [
    { name: "Entry Cap", value: formatCompactUsd(scan.marketCapUsd), inline: true },
    { name: "Liquidity", value: formatCompactUsd(scan.liquidityUsd), inline: true },
    {
      name: "Vol (5m / 24h)",
      value: `${formatCompactUsd(scan.volume5mUsd)} / ${formatCompactUsd(scan.volume24hUsd)}`,
      inline: true,
    },
    { name: "Risk", value: riskText, inline: true },
    { name: "Team Triage", value: `${quality.score}/100 · ${quality.tier}`, inline: true },
    {
      name: "Top 10 Holders",
      value:
        typeof scan.top10HolderPct === "number" && Number.isFinite(scan.top10HolderPct)
          ? `${scan.top10HolderPct.toFixed(1)}%`
          : "N/A",
      inline: true,
    },
    { name: "Caller Stats", value: callerStats, inline: true },
    {
      name: "Source",
      value: `${platform} · ${safeField(event.guildId, 80)} · ${event.isFirstCall ? "First call" : "Follow-up"}`,
      inline: false,
    },
    { name: "Links", value: links, inline: false },
  ];

  if (scan.riskFlags.length > 0) {
    fields.splice(6, 0, {
      name: "Flags",
      value: scan.riskFlags.slice(0, 5).map((f) => safeField(f, 60)).join(", "),
      inline: false,
    });
  }
  if (quality.reasons.length > 0) {
    fields.push({ name: "Hard Rejects", value: quality.reasons.map((reason) => safeField(reason, 80)).join(" · ").slice(0, 1024), inline: false });
  }

  return {
    allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
    embeds: [
      {
        title: `Monetized Pick · $${symbol} (${tokenName})`,
        url: `https://www.geckoterminal.com/solana/tokens/${encodedMint}`,
        description: `Called by **${callerName}** (${callerHandle})\n\`${mint}\``,
        color,
        fields,
        footer: { text: `Scanny · Call #${event.callId}` },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

async function sendDiscordWebhookPayload(
  rawUrl: string | undefined,
  payload: unknown,
  label: string,
  options: TeamWebhookOptions = {},
): Promise<boolean> {
  const url = validateDiscordWebhookUrl(rawUrl);
  const warn = (message: string) => {
    try {
      options.warn?.(message);
    } catch {
      /* best effort */
    }
  };
  if (!url) {
    if (rawUrl) {
      warn(`${label} webhook URL is invalid; delivery skipped.`);
    }
    return false;
  }

  const requestedTimeout = options.timeoutMs ?? 3_000;
  const timeoutMs = Number.isFinite(requestedTimeout)
    ? Math.min(5_000, Math.max(1, requestedTimeout))
    : 3_000;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Webhook delivery timed out"));
      }, timeoutMs);
    });
    const response = await Promise.race([
      (options.fetch ?? globalThis.fetch)(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
        redirect: "error",
      }),
      deadline,
    ]);
    if (!response.ok) {
      warn(`${label} webhook delivery failed.`);
      return false;
    }
    return true;
  } catch {
    warn(`${label} webhook delivery failed or timed out.`);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function postMonetizedCallerWebhook(
  event: MonetizedCallerWebhookEvent,
  options: TeamWebhookOptions = {},
): Promise<boolean> {
  const rawUrl =
    options.url ??
    process.env["MONETIZED_CALLERS_WEBHOOK_URL"] ??
    process.env["TEAM_MONETIZATION_WEBHOOK_URL"];
  return sendDiscordWebhookPayload(
    rawUrl,
    buildMonetizedCallerWebhookPayload(event),
    "Monetized caller",
    options,
  );
}

export async function postMonetizedCallWebhook(
  event: MonetizedCallWebhookEvent,
  options: TeamWebhookOptions = {},
): Promise<boolean> {
  if (event.caller.certificationStatus !== "certified") return false;
  const rawUrl =
    options.url ??
    process.env["MONETIZED_CALLS_WEBHOOK_URL"] ??
    process.env["TEAM_MONETIZATION_WEBHOOK_URL"];
  return sendDiscordWebhookPayload(
    rawUrl,
    buildMonetizedCallWebhookPayload(event),
    "Monetized call",
    options,
  );
}
