import { db } from "@workspace/db";
import { scanDisplayPreferencesTable as preferences, tokenScansTable as scans } from "@workspace/db/schema";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { DEFAULT_FIELDS, SCAN_FIELDS, isScanFieldList } from "../../../../shared/scanDisplay.mjs";
import { isValidSolanaPublicKey } from "./adminWalletAuth";
import { buildCanonicalScanCard, type ScanCardLine } from "./scanCardModel";
import type { LiveTokenAnalytics } from "./solanaScanner";

export interface ScanDisplayPreference {
  fields: string[];
  customized: boolean;
}

function defaults(): ScanDisplayPreference {
  return { fields: [...DEFAULT_FIELDS], customized: false };
}

export async function getScanDisplayPreference(scope: string): Promise<ScanDisplayPreference> {
  const [row] = await db.select({ fields: preferences.fields }).from(preferences)
    .where(eq(preferences.scope, scope)).limit(1);
  return row && isScanFieldList(row.fields)
    ? { fields: row.fields, customized: true }
    : defaults();
}

export async function saveScanDisplayPreference(scope: string, fields: string[]): Promise<ScanDisplayPreference> {
  if (!isScanFieldList(fields)) throw new TypeError("Invalid scan display fields");
  await db.insert(preferences).values({ scope, fields }).onConflictDoUpdate({
    target: preferences.scope,
    set: { fields, updatedAt: new Date() },
  });
  return { fields, customized: true };
}

export async function resetScanDisplayPreference(scope: string): Promise<ScanDisplayPreference> {
  await db.delete(preferences).where(eq(preferences.scope, scope));
  return defaults();
}

// Presentation is optional. A slow or unavailable preferences table must not
// hold up a scan. Settings requests still surface database failures to the user.
export async function getScanDisplayFields(scope: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      getScanDisplayPreference(scope),
      new Promise<ScanDisplayPreference>((resolve) => {
        timer = setTimeout(() => resolve(defaults()), 250);
      }),
    ]);
    return result.fields;
  } catch {
    return defaults().fields;
  } finally {
    clearTimeout(timer);
  }
}

const previewFields = SCAN_FIELDS.map((field) => field.id);

// Dashboard previews contain presentation text only. Even a deployer's
// abbreviated address and token-supplied link destinations stay out of the API.
function previewLine(line: ScanCardLine) {
  return line.map((span) => {
    if (span.type === "codeLink") return { type: "code", text: "Hidden" };
    if (span.type === "link") return { type: "text", text: span.label };
    return {
      type: span.type,
      text: span.text.replace(/https?:\/\/\S+|[A-Za-z0-9]{32,}/gi, "…").slice(0, 256),
    };
  });
}

function previewCard(snapshot: Record<string, unknown> | null) {
  if (!snapshot || typeof snapshot.mint !== "string" || !isValidSolanaPublicKey(snapshot.mint) ||
      typeof snapshot.name !== "string" || !snapshot.name.trim() ||
      typeof snapshot.symbol !== "string" || !snapshot.symbol.trim() ||
      typeof snapshot.riskLevel !== "string" || !["low", "medium", "high", "critical"].includes(snapshot.riskLevel) ||
      !snapshot.links || typeof snapshot.links !== "object" || Array.isArray(snapshot.links) ||
      ![snapshot.priceUsd, snapshot.marketCapUsd, snapshot.liquidityUsd, snapshot.volume5mUsd,
        snapshot.volume24hUsd, snapshot.priceChange5m].every(Number.isFinite)) return null;
  try {
    const card = buildCanonicalScanCard(snapshot as unknown as LiveTokenAnalytics,
      undefined, undefined, previewFields);
    return {
      mint: card.mint,
      heading: previewLine(card.heading),
      color: card.color,
      warning: card.warning ? "Some analytics were unavailable for this scan." : null,
      sections: card.sections.map(({ name, fieldIds, lines }) => ({
        name, fieldIds, lines: lines.map(previewLine),
      })),
    };
  } catch {
    // A partial or incompatible historical snapshot should not hide other scans.
    return null;
  }
}

export type RecentScanSource = { guildId: string } | { discordUserId: string } | "team-guilds";

export async function getRecentScanCards(source: RecentScanSource) {
  // Personal Discord scope is the signed scanner, including their DMs. A team
  // wallet has no Discord identity, so its sample excludes DMs and Telegram.
  const filter = source === "team-guilds"
    ? sql`${scans.guildId} ~ '^[1-9][0-9]{0,19}$'`
    : "guildId" in source
      ? eq(scans.guildId, source.guildId)
      : eq(scans.scannedByDiscordId, source.discordUserId);
  const rows = await db.select({ id: scans.id, scannedAt: scans.scannedAt, rawSnapshot: scans.rawSnapshot })
    .from(scans).where(and(filter, isNotNull(scans.rawSnapshot)))
    .orderBy(desc(scans.scannedAt), desc(scans.id)).limit(10);
  return rows.flatMap(({ id, scannedAt, rawSnapshot }) => {
    const card = previewCard(rawSnapshot);
    return card ? [{ id, scannedAt, card }] : [];
  });
}
