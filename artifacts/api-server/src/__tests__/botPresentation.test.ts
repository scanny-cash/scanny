import { describe, expect, it } from "vitest";
import {
  BOT_COLORS,
  SCANNY_HELP_DESCRIPTION,
  SCANNY_HELP_TITLE,
  SCANNY_PRODUCT_NAME,
  buildHelpEmbedFields,
  buildHelpSections,
  buildScanExternalLinks,
  buildScanHeading,
  formatMultiplier,
  formatRiskLabel,
  pnlEmbedColor,
  statusEmbedColor,
} from "../services/botPresentation";

describe("botPresentation shared helpers", () => {
  it("keeps Scanny voice constants for cross-bot copy", () => {
    expect(SCANNY_PRODUCT_NAME).toBe("Scanny");
    expect(SCANNY_HELP_TITLE).toBe("Scanny Commands");
    expect(SCANNY_HELP_DESCRIPTION.toLowerCase()).toContain("solana");
    expect(SCANNY_HELP_DESCRIPTION.toLowerCase()).not.toContain("buy");
  });

  it("formats risk and PnL values with a consistent hierarchy", () => {
    expect(formatRiskLabel("low", 12)).toBe("LOW · Score 12");
    expect(formatRiskLabel("critical", null)).toBe("CRITICAL");
    expect(formatMultiplier(2.456)).toBe("2.46x");
    expect(formatMultiplier(0.8)).toBe("0.80x");
    expect(pnlEmbedColor(1.2)).toBe(BOT_COLORS.pnlPositive);
    expect(pnlEmbedColor(0.7)).toBe(BOT_COLORS.pnlNegative);
    expect(statusEmbedColor("certified")).toBe(BOT_COLORS.statusCertified);
    expect(statusEmbedColor("eligible")).toBe(BOT_COLORS.statusEligible);
    expect(statusEmbedColor("unqualified")).toBe(BOT_COLORS.statusDefault);
  });

  it("exposes complete help sections without public buy language", () => {
    const sections = buildHelpSections();
    const fields = buildHelpEmbedFields();
    const joined = sections
      .flatMap((section) => [section.name, ...section.lines])
      .join("\n");

    expect(sections.map((section) => section.name)).toEqual([
      "Scanning",
      "Caller tools",
      "Treasury",
      "Help",
    ]);
    expect(joined).toContain("/scan");
    expect(joined).toContain("within 15 seconds");
    expect(joined).toContain("/pnl");
    expect(joined).toContain("/status");
    expect(joined).toContain("/callstatus");
    expect(joined).toContain("/wallet");
    expect(joined).toContain("/treasury");
    expect(joined).toContain("/help");
    expect(joined).toContain("/commands");
    expect(joined.toLowerCase()).not.toContain("buy");
    expect(joined).not.toContain("/display");
    expect(fields[0]?.value).toContain("/display");
    expect(fields).toHaveLength(4);
    expect(fields.every((field) => field.inline === false)).toBe(true);
    expect(fields.map((field) => field.value).join("\n")).toContain("/scan");
  });

  it("builds labeled Chart/Pump/RugCheck/Solscan links for button rows", () => {
    const links = buildScanExternalLinks({
      chart: "https://www.geckoterminal.com/solana/tokens/bonk",
      solscan: "https://solscan.io/token/bonk",
      rugcheck: "https://rugcheck.xyz/tokens/bonk",
      pumpfun: "https://pump.fun/coin/bonk",
    });

    expect(links.map((link) => link.id)).toEqual([
      "chart",
      "pump",
      "rugcheck",
      "solscan",
    ]);
    expect(links.map((link) => `${link.emoji} ${link.label}`)).toEqual([
      "📈 Chart",
      "🧪 Pump.fun",
      "🛡 RugCheck",
      "🔎 Solscan",
    ]);
    expect(links.every((link) => link.url.startsWith("https://"))).toBe(true);
  });

  it("builds a compact Scanny scan heading", () => {
    expect(buildScanHeading("Bonk", "bonk")).toBe(
      "🆕 💊 **BONK - $BONK**",
    );
  });
});
