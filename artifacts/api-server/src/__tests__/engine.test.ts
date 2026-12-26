import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callersTable,
  callsTable,
  callThesesTable,
  tokenScansTable,
  cardShareLinksTable,
  type Call,
} from "@workspace/db/schema";
import { and, eq } from "drizzle-orm";
import * as cardShareLinks from "../services/cardShareLinks";
import { resolveCardShareRedirect } from "../services/cardShareLinks";

async function readShareDraft(buttonUrl: string): Promise<URL> {
  expect(buttonUrl.length).toBeLessThanOrEqual(512);
  const token = new URL(buttonUrl).pathname.split("/").at(-2)!;
  try {
    return new URL((await resolveCardShareRedirect(token, "pnl"))!);
  } finally {
    await db.delete(cardShareLinksTable).where(eq(cardShareLinksTable.token, token));
  }
}
import type { GroupCaller } from "../services/callerGroupService";
import {
  canDismissScan,
  calculateCallPnl,
  createDiscordScanActionRows,
  createPnlShareActionRow,
  deleteDismissedScanHistoryEntry,
  executeDiscordCommand,
  formatCallAge,
  formatCopyCaReply,
  getPersonalScanTracking,
  isPrivateSlashCommand,
  maskPayoutWalletAddress,
  parsePrivateWalletReply,
  SCAN_DISMISS_WINDOW_MS,
  SLASH_COMMANDS,
} from "../services/discordBot";
import {
  getCallThesisForUser,
  listCallThesesForGuild,
  listLatestCallThesesForCoin,
  upsertCallThesis,
} from "../services/callThesisService";
import {
  buildScannerEmbed,
  extractSolanaAddresses,
  isValidSolanaAddress,
  scanSolanaTokenLive,
  type LiveTokenAnalytics,
} from "../services/solanaScanner";
import { handleTelegramCallbackQuery } from "../services/telegramBot";
import * as solanaScanner from "../services/solanaScanner";
import {
  canApproveCertificationException,
  buildLeaderboard,
  evaluateCallerCertification,
} from "../services/certificationEngine";
import {
  buildPnlCandlestickChartMarkup,
  generatePnlCardImage,
  normalizeTokenImageUrl,
  normalizePnlCandles,
} from "../services/pnlCard";
import * as pnlCard from "../services/pnlCard";
import {
  getPeakMarketCapWithinInterval,
  getPnlMarketCapCandles,
  mergePreAndPostMigrationCandles,
} from "../services/marketChart";
import * as marketChart from "../services/marketChart";

describe("M1: Live Solana Scanner & Discord Formatting", () => {
  it("validates and extracts Solana base58 mint addresses from Discord chat messages", () => {
    const bonkMint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    expect(isValidSolanaAddress(bonkMint)).toBe(true);
    expect(isValidSolanaAddress("not-a-solana-mint!")).toBe(false);

    const extracted = extractSolanaAddresses(
      `yo check this out ${bonkMint} looks early!`,
    );
    expect(extracted).toEqual([bonkMint]);
  });

  it("resolves live Solana token analytics and builds a Discord embed", async () => {
    const bonkMint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const scan = await scanSolanaTokenLive(bonkMint);

    expect(scan.mint).toBe(bonkMint);
    expect(scan.symbol.toUpperCase()).toContain("BONK");
    expect(scan.priceUsd).toBeGreaterThan(0);
    expect(scan.marketCapUsd).toBeGreaterThan(0);
    expect(scan.liquidityUsd).toBeGreaterThan(0);
    expect(["geckoterminal", "jupiter"]).toContain(scan.dataSources[0]);
    expect(scan.dataSources).not.toContain("dexscreener");
    expect(["low", "medium", "high", "critical"]).toContain(scan.riskLevel);
    expect(Array.isArray(scan.riskFlags)).toBe(true);

    const embed = buildScannerEmbed(scan, {
      firstCallPerformance: {
        username: "laoyski",
        avatarUrl: "https://cdn.example.com/avatar.png",
        entryMarketCapUsd: 42_500,
        callAge: "36m",
        currentMultiplier: 1.5,
        peakMultiplier: 2.0,
      },
    });

    expect(embed.title).toBe("🆕 💊 **BONK - $BONK**");
    const fieldNames = embed.fields.map((field) => field.name);
    expect(fieldNames[0]).toBe("Market");
    expect(fieldNames).toContain("Links");
    expect(fieldNames[fieldNames.length - 1]).toBe("Links");
    if (fieldNames.includes("Holders")) {
      expect(fieldNames).toContain("Risk");
    }
    const allText = [
      embed.description,
      ...embed.fields.map((field) => field.value),
    ].join("\n");
    expect(allText).toContain("FDV:");
    expect(allText).toContain("Age:");
    const callerFooter =
      "🏆 @laoyski called at $42.5K · 36m · Current 1.50x · Peak 2.00x";
    expect(embed.footerText).toBe(callerFooter);
    expect(embed.footerIconUrl).toBe("https://cdn.example.com/avatar.png");
    expect(embed.description).not.toContain(callerFooter);
    expect(allText).toContain("Chart:");
    expect(allText).toContain("More:");

    const fixedFdvEmbed = buildScannerEmbed(
      { ...scan, fdvUsd: 5_000 },
      undefined,
      { fdvUsd: 4_500, scannedAt: new Date() },
    );
    const fixedFdvText = [
      fixedFdvEmbed.description,
      ...fixedFdvEmbed.fields.map((field) => field.value),
    ].join("\n");
    expect(fixedFdvText).toContain("$4.5K ➡️ **$5.0K**");

    const enrichedEmbed = buildScannerEmbed({
      ...scan,
      isPumpFun: true,
      solanaTrackerMetrics: {
        pumpCurvePct: 91,
        holderCount: 201,
        topHolderPercentages: [3.2, 3, 2.6, 2.5, 2.4],
        averageTopHolderAgeWeeks: 24,
        snipers: { count: 4, percentage: 0.0308 },
        bundlers: {
          count: 3,
          percentage: 2.1,
          initialPercentage: 4.3,
        },
        insiders: { count: 2, percentage: 1.2 },
        freshWallets: {
          count: 5,
          percentage: 4,
          initialPercentage: 14,
        },
        devPercentage: 0,
        sniperConfidence: 88,
        deployerAddress: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        buySellTaxes: {
          hasBuyTax: true,
          hasSellTax: true,
          hasTransferTax: false,
          buyTaxPct: 3,
          sellTaxPct: 3,
          transferTaxPct: null,
        },
        poolFees: {
          dex: "raydium",
          tradeFeePct: 0.25,
          creatorFeePct: null,
          totalFeePct: 0.25,
        },
        totalEffectiveFeePct: 6.25,
        sniperAddresses: [
          { address: "A", initiallyAcquiredPct: 1, currentHoldingPct: 0 },
          { address: "B", initiallyAcquiredPct: 1, currentHoldingPct: 0.5 },
        ],
        bundlerAddresses: [
          { address: "C", initiallyAcquiredPct: 2, currentHoldingPct: 0 },
        ],
      },
      analyticsWarning: null,
    });
    const enrichedText = [
      enrichedEmbed.description,
      ...enrichedEmbed.fields.map((field) => field.value),
    ].join("\n");
    expect(enrichedText).toContain("91%** @ Pump");
    expect(enrichedText).toContain("TH: **3.2**");
    expect(enrichedText).toContain("Total: **201**");
    expect(enrichedText).toContain("avg **24w** top-wallet age");
    expect(enrichedText).toContain("Bundlers: 3");
    expect(enrichedText).toContain("Snipers: 4 · **0.031%**");
    expect(enrichedText).toContain("Fresh: 5");
    expect(enrichedText).toContain("DEV: **0%**");
    expect(enrichedText).toContain("conf **88**");
    expect(enrichedText).toContain("buy 3% · sell 3%");
    expect(enrichedText).toContain("Fee: **6.3%**");
    expect(enrichedText).toContain("1 dumped / 1 holding");
    expect(enrichedText).not.toContain("DexScreener paid");
    expect(enrichedText).toContain("Deployer:");
    expect(enrichedEmbed.description).toContain("```");
  }, 15_000);
});

describe("M1: Caller Stats and Private Payout Wallet Commands", () => {
  it("keeps wallet setup private, validates addresses, and only confirms a masked wallet", async () => {
    const discordUserId = `wallet-test-${Date.now()}`;
    const ctx = {
      discordUserId,
      username: "wallet_test",
      displayName: "Wallet Test",
      guildId: "wallet-test",
    };
    const wallet = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const maskedWallet = maskPayoutWalletAddress(wallet);

    try {
      const initial = await executeDiscordCommand("/wallet", ctx);
      expect(initial.ephemeral).toBe(true);
      expect(initial.content).toContain("No payout wallet is set");

      const invalid = await executeDiscordCommand("/wallet not-a-wallet", ctx);
      expect(invalid.ephemeral).toBe(true);
      expect(invalid.content).toContain("not a valid Solana address");
      const [callerAfterInvalid] = await db
        .select()
        .from(callersTable)
        .where(eq(callersTable.discordUserId, discordUserId));
      expect(callerAfterInvalid?.payoutWallet).toBeNull();

      const saved = await executeDiscordCommand(`/wallet ${wallet}`, ctx);
      expect(saved.ephemeral).toBe(true);
      expect(saved.content).toContain(maskedWallet);
      expect(saved.content).not.toContain(wallet);

      const [caller] = await db
        .select()
        .from(callersTable)
        .where(eq(callersTable.discordUserId, discordUserId));
      const [groupProfile] = await db
        .select()
        .from(callerGroupProfilesTable)
        .where(
          and(
            eq(callerGroupProfilesTable.callerId, caller!.id),
            eq(callerGroupProfilesTable.guildId, "wallet-test"),
          ),
        );
      expect(groupProfile?.payoutWallet).toBe(wallet);

      const status = await executeDiscordCommand("/status", ctx);
      expect(status.embed?.title).toContain("Caller Status");
      expect(status.embed?.fields.some((field) => field.name === "Hit Rate")).toBe(
        true,
      );
      expect(status.embed?.url).toBe("");
      const statusFields = Object.fromEntries(
        (status.embed?.fields ?? []).map((field) => [field.name, field.value]),
      );
      expect(statusFields["All-Time Calls"]).toBe("**0 / 10**");
      expect(statusFields["Hit Rate"]).toBe("**0%**");
      expect(JSON.stringify(statusFields)).not.toMatch(/NEED MORE|PASS|FAIL/);

      expect(isPrivateSlashCommand("wallet")).toBe(true);
      expect(isPrivateSlashCommand("callstatus")).toBe(true);
      expect(isPrivateSlashCommand("status")).toBe(false);
      expect(isPrivateSlashCommand("theses")).toBe(false);
    } finally {
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, discordUserId));
    }
  });
});

describe("private standing", () => {
  it("looks up the caller account and keeps a suspended verdict ephemeral", async () => {
    const discordUserId = `standing-test-${Date.now()}`;
    const ctx = { discordUserId, username: "standing_test", guildId: "standing-test" };
    try {
      await executeDiscordCommand("/callstatus", ctx);
      const [identity] = await db.select().from(callersTable)
        .where(eq(callersTable.discordUserId, discordUserId));
      await db.update(callerGroupProfilesTable).set({ certificationStatus: "certified" })
        .where(eq(callerGroupProfilesTable.callerId, identity!.id));
      vi.stubEnv("PRIVATE_TRADER_WEBHOOK_URL", "https://trader.invalid/signals");
      vi.stubEnv("PRIVATE_TRADER_WEBHOOK_SECRET", "test".repeat(10));
      const request = vi.fn().mockResolvedValue(Response.json({
        state: "ledger", callerId: identity!.id, points: -8, suspended: true, calculatedMs: Date.now(),
      }));
      vi.stubGlobal("fetch", request);
      const result = await executeDiscordCommand("/callstatus", ctx);
      expect(result.ephemeral).toBe(true);
      expect(result.embed?.description).toContain("Monetization suspended");
      expect(result.embed?.description).toContain("-8 points");
      expect(JSON.parse(request.mock.calls[0]![1].body)).toEqual({callerId:identity!.id});
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await db.delete(callersTable).where(eq(callersTable.discordUserId, discordUserId));
    }
  });
});

describe("private Discord wallet replies", () => {
  it("accepts a valid raw wallet or /wallet command and rejects other text", () => {
    const wallet = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    expect(parsePrivateWalletReply(wallet)).toBe(wallet);
    expect(parsePrivateWalletReply(`/wallet ${wallet}`)).toBe(wallet);
    expect(parsePrivateWalletReply("/wallet")).toBeNull();
    expect(parsePrivateWalletReply("hello")).toBeNull();
  });
});

describe("scan dismissal", () => {
  it("allows undo through 15 seconds, but not after", () => {
    const createdAt = 1_000_000;
    expect(SCAN_DISMISS_WINDOW_MS).toBe(15_000);
    expect(canDismissScan(createdAt, createdAt + SCAN_DISMISS_WINDOW_MS)).toBe(
      true,
    );
    expect(
      canDismissScan(createdAt, createdAt + SCAN_DISMISS_WINDOW_MS + 1),
    ).toBe(false);
    expect(canDismissScan(createdAt, createdAt - 1)).toBe(false);
  });

  it("builds action and Chart/Pump/RugCheck/Solscan link rows", () => {
    const scan = {
      mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      links: {
        chart: "https://www.geckoterminal.com/solana/tokens/bonk",
        birdeye: "https://birdeye.so/token/bonk",
        solscan: "https://solscan.io/token/bonk",
        rugcheck: "https://rugcheck.xyz/tokens/bonk",
        pumpfun: "https://pump.fun/coin/bonk",
        photon: "https://photon-sol.tinyastro.io/en/lp/bonk",
      },
    } as LiveTokenAnalytics;

    const rows = createDiscordScanActionRows(scan, 42, 99).map((row) =>
      row.toJSON(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.components).toEqual([
      expect.objectContaining({ label: "Close", style: 4 }),
      expect.objectContaining({ label: "Refresh" }),
      expect.objectContaining({ label: "Add thesis" }),
      expect.objectContaining({ label: "PnL card" }),
    ]);
  });

  it("removes only the matching user's scan history entry", async () => {
    const suffix = Date.now().toString().replaceAll("0", "2").replaceAll("1", "3");
    const mint = `${suffix}${"A".repeat(32 - suffix.length)}`;
    const discordUserId = `scan-dismiss-${suffix}`;
    const guildId = `scan-dismiss-guild-${suffix}`;
    const channelId = `scan-dismiss-channel-${suffix}`;
    const [caller] = await db
      .insert(callersTable)
      .values({
        discordUserId,
        username: "dismiss_tester",
        displayName: "Dismiss Tester",
        guildId,
      })
      .returning();
    const [scan] = await db
      .insert(tokenScansTable)
      .values({
        mint,
        symbol: "TEST",
        name: "Dismiss Test",
        priceUsd: 0.01,
        marketCapUsd: 10_000,
        liquidityUsd: 2_000,
        guildId,
        scannedByDiscordId: discordUserId,
        channelId,
      })
      .returning({ id: tokenScansTable.id });
    const [call] = await db
      .insert(callsTable)
      .values({
        callerId: caller!.id,
        mint,
        symbol: "TEST",
        name: "Dismiss Test",
        guildId,
        channelId,
        entryPriceUsd: 0.01,
        entryMarketCapUsd: 10_000,
        currentPriceUsd: 0.01,
        currentMarketCapUsd: 10_000,
        athPriceUsd: 0.01,
        athMarketCapUsd: 10_000,
      })
      .returning({ id: callsTable.id });

    try {
      expect(
        await deleteDismissedScanHistoryEntry({
          scanId: scan!.id,
          mint,
          discordUserId: "someone-else",
          channelId,
        }),
      ).toBe(false);
      expect(
        await deleteDismissedScanHistoryEntry({
          scanId: scan!.id,
          mint,
          discordUserId,
          channelId,
          callId: call!.id,
        }),
      ).toBe(true);
      const [remainingScan] = await db
        .select()
        .from(tokenScansTable)
        .where(eq(tokenScansTable.id, scan!.id));
      expect(remainingScan).toBeUndefined();
      const [remainingCall] = await db
        .select()
        .from(callsTable)
        .where(eq(callsTable.id, call!.id));
      expect(remainingCall).toBeUndefined();
    } finally {
      await db
        .delete(tokenScansTable)
        .where(eq(tokenScansTable.id, scan!.id));
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, discordUserId));
    }
  });
});

describe("one-time certification exception availability", () => {
  it.each(["unqualified", "eligible", "revoked"])("allows an explicit admin exception for %s callers", (status) => {
    expect(canApproveCertificationException(status)).toBe(true);
  });
  it.each(["certified", "", "unknown"])("rejects duplicate or unsupported status %s", (status) => {
    expect(canApproveCertificationException(status)).toBe(false);
  });
});

describe("Discord commands list", () => {
  it("shows the complete command list from /commands and registers the slash command", async () => {
    const ctx = {
      discordUserId: "commands-list-test",
      username: "commands_test",
      displayName: "Commands Test",
    };
    const result = await executeDiscordCommand("/commands", ctx);
    const invalidPnl = await executeDiscordCommand("/pnl not-a-mint", ctx);
    const removedLeaderboard = await executeDiscordCommand("/lb", ctx);
    const removedTopAlias = await executeDiscordCommand("/top", ctx);
    const removedProfile = await executeDiscordCommand("/profile", ctx);
    const removedCall = await executeDiscordCommand(
      "/call DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      ctx,
    );
    const listedCommands =
      result.embed?.fields.map((field) => field.value).join("\n") ?? "";
    const registeredNames = SLASH_COMMANDS.map((command) => command.toJSON().name);

    expect(result.command).toBe("commands");
    expect(result.embed?.title).toBe("Scanny Commands");
    expect(result.embed?.url).toBe("");
    expect(listedCommands).toContain("/scan");
    expect(listedCommands).toContain("within 15 seconds");
    // The removed /call command must stay unlisted; /callstatus is a different command.
    expect(listedCommands).not.toMatch(/\/call(?![a-z])/);
    expect(listedCommands).not.toContain("/profile");
    expect(listedCommands).not.toContain("/lb");
    expect(listedCommands.toLowerCase()).not.toContain("buy");
    expect(listedCommands).not.toContain("/holders");
    expect(listedCommands).not.toContain("/x");
    expect(listedCommands).toContain("/pnl");
    expect(listedCommands).toContain("/wallet");
    expect(listedCommands).toContain("/status");
    expect(listedCommands).toContain("/callstatus");
    expect(listedCommands).not.toContain("/hitrate");
    expect(listedCommands).toContain("/commands");
    expect(listedCommands).not.toContain("/earners");
    expect(listedCommands).not.toContain("/vaults");
    expect(listedCommands).not.toContain("25%");
    expect(listedCommands).not.toContain("net-profit share");
    expect(listedCommands).not.toContain("/theses");
    expect(registeredNames).toContain("commands");
    expect(registeredNames).toContain("callstatus");
    expect(registeredNames).toContain("status");
    expect(registeredNames).not.toContain("call");
    expect(registeredNames).not.toContain("profile");
    expect(registeredNames).not.toContain("lb");
    expect(registeredNames).not.toContain("hitrate");
    expect(registeredNames).not.toContain("theses");
    expect(registeredNames).toContain("pnl");
    expect(registeredNames).not.toContain("holders");
    expect(registeredNames).not.toContain("x");
    expect(registeredNames).not.toContain("earners");
    expect(registeredNames).not.toContain("vaults");
    expect(invalidPnl.content).toContain("Usage: `/pnl [solana_mint_address]`");
    expect(removedCall.command).toBe("help");
    expect(removedCall.data?.callId).toBeUndefined();
    expect(removedProfile.command).toBe("help");
    expect(removedLeaderboard.command).toBe("help");
    expect(removedTopAlias.command).toBe("help");
  });

  it("keeps the real fee-collection Solscan link", async () => {
    const ctx = {
      discordUserId: "treasury-command-test",
      username: "treasury_test",
      displayName: "Treasury Test",
    };
    const treasury = await executeDiscordCommand("/treasury", ctx);

    expect(treasury.embed?.description).not.toContain("%");
    expect(treasury.embed?.title).toBe("Open treasury on Solscan");
    expect(treasury.embed?.url).toBe(
      "https://solscan.io/account/HVWyCKiCoLkQu1W73b35q3xJhhsu4rZrCMa2EPHibgGF",
    );
    expect(treasury.embed?.description).toBe("");
    expect(treasury.embed?.timestamp).toBe("");
  });

  it("saves one editable thesis per member and lists it within its server", async () => {
    const suffix = Date.now().toString();
    const discordUserId = `call-thesis-test-${suffix}`;
    const guildId = `call-thesis-guild-${suffix}`;
    const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    let callId: number | undefined;

    try {
      const [caller] = await db
        .insert(callersTable)
        .values({
          discordUserId,
          username: "thesis_tester",
          displayName: "Thesis Tester",
          guildId,
        })
        .returning();
      const [call] = await db
        .insert(callsTable)
        .values({
          callerId: caller!.id,
          mint,
          symbol: "THS",
          name: "Thesis Token",
          guildId,
          channelId: "test-channel",
          messageId: "test-call-message-id",
          entryPriceUsd: 0.01,
          entryMarketCapUsd: 10_000,
          currentPriceUsd: 0.01,
          currentMarketCapUsd: 10_000,
          athPriceUsd: 0.01,
          athMarketCapUsd: 10_000,
        })
        .returning();
      callId = call!.id;

      const first = await upsertCallThesis({
        callId,
        guildId,
        channelId: "test-channel",
        parentMessageId: "test-call-message-id",
        mint,
        symbol: "THS",
        name: "Thesis Token",
        discordUserId,
        username: "thesis_tester",
        displayName: "Thesis Tester",
        thesis: "First thesis with catalysts and risk notes.",
      });
      const updated = await upsertCallThesis({
        callId,
        guildId,
        channelId: "test-channel",
        parentMessageId: "test-call-message-id",
        mint,
        symbol: "THS",
        name: "Thesis Token",
        discordUserId,
        username: "thesis_tester",
        displayName: "Thesis Tester",
        thesis: "Updated thesis with a new catalyst.",
      });
      const scanOnly = await upsertCallThesis({
        callId: null,
        guildId,
        channelId: "test-channel",
        parentMessageId: "test-scan-message-id",
        mint,
        symbol: "THS",
        name: "Thesis Token",
        discordUserId: `${discordUserId}-scan`,
        username: "scan_tester",
        displayName: "Scan Tester",
        thesis: "A scan-only thesis that does not create a caller call.",
      });
      await upsertCallThesis({
        callId: null,
        guildId,
        channelId: "test-channel",
        parentMessageId: "test-reposted-scan-message-id",
        mint,
        symbol: "THS",
        name: "Thesis Token",
        discordUserId,
        username: "thesis_tester",
        displayName: "Thesis Tester",
        thesis: "The latest thesis should follow the coin to reposts.",
      });
      const saved = await getCallThesisForUser(
        "test-call-message-id",
        discordUserId,
      );
      const listed = await listCallThesesForGuild(guildId, mint);
      const latestByCoin = await listLatestCallThesesForCoin(guildId, mint);

      expect(first?.submission.thesis).toContain("First thesis");
      expect(updated?.previous?.thesis).toContain("First thesis");
      expect(saved?.thesis).toBe("Updated thesis with a new catalyst.");
      expect(scanOnly?.submission.callId).toBeNull();
      expect(listed).toHaveLength(3);
      expect(latestByCoin).toHaveLength(2);
      expect(
        latestByCoin.find(
          (entry) => entry.submitterUsername === "thesis_tester",
        )?.thesis,
      ).toBe("The latest thesis should follow the coin to reposts.");
      expect(
        latestByCoin.find((entry) => entry.submitterUsername === "scan_tester")
          ?.thesis,
      ).toContain("does not create a caller call");
    } finally {
      await db
        .delete(callThesesTable)
        .where(eq(callThesesTable.guildId, guildId));
      if (callId !== undefined) {
        await db.delete(callsTable).where(eq(callsTable.id, callId));
      }
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, discordUserId));
    }
  });

  it("uses a caller's first scan as the entry and keeps their best scanned price", async () => {
    const discordUserId = `scan-pnl-test-${Date.now()}`;
    const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    try {
      await db.insert(tokenScansTable).values([
        {
          mint,
          symbol: "TEST",
          name: "Test Token",
          priceUsd: 0.01,
          marketCapUsd: 10_000,
          liquidityUsd: 2_000,
          scannedByDiscordId: discordUserId,
          scannedAt: new Date("2026-12-01T00:00:00Z"),
        },
        {
          mint,
          symbol: "TEST",
          name: "Test Token",
          priceUsd: 0.03,
          marketCapUsd: 30_000,
          liquidityUsd: 3_000,
          scannedByDiscordId: discordUserId,
          scannedAt: new Date("2026-12-02T00:00:00Z"),
        },
      ]);

      const tracking = await getPersonalScanTracking(discordUserId, mint);
      expect(tracking?.entryScan.priceUsd).toBe(0.01);
      expect(tracking?.bestMultiplier).toBe(3);
    } finally {
      await db
        .delete(tokenScansTable)
        .where(eq(tokenScansTable.scannedByDiscordId, discordUserId));
    }
  });

  it("shows scan-only coins in /pnl without adding a certification call", async () => {
    const discordUserId = `scan-only-pnl-test-${Date.now()}`;
    const suffix = Date.now().toString().replaceAll("0", "2").replaceAll("1", "3");
    const mint = `${suffix}${"A".repeat(32 - suffix.length)}`;
    const liveScan: LiveTokenAnalytics = {
      mint,
      symbol: "TEST",
      name: "Test Token",
      pairAddress: null,
      dexId: "test",
      priceUsd: 0.0108,
      marketCapUsd: 4_700,
      fdvUsd: null,
      liquidityUsd: 10_000,
      volume5mUsd: 0,
      volume1hUsd: 0,
      volume6hUsd: 0,
      volume24hUsd: 0,
      priceChange5m: 0,
      priceChange1h: 0,
      priceChange6h: 0,
      priceChange24h: 0,
      buys5m: null,
      sells5m: null,
      buys24h: 0,
      sells24h: 0,
      top10HolderPct: null,
      solanaTrackerMetrics: null,
      analyticsWarning: null,
      riskScore: null,
      riskLevel: "low",
      riskFlags: [],
      mintAuthorityRevoked: null,
      freezeAuthorityRevoked: null,
      lpBurnedPct: null,
      isPumpFun: false,
      pairCreatedAt: null,
      imageUrl: null,
      links: {
        chart: "https://www.geckoterminal.com/solana/tokens/test",
        birdeye: "https://birdeye.so",
        solscan: "https://solscan.io",
        rugcheck: "https://rugcheck.xyz",
        pumpfun: "https://pump.fun",
        photon: "https://photon-sol.tinyastro.io",
      },
      dataSources: ["test"],
      fetchedAt: new Date().toISOString(),
    };
    const scanSpy = vi
      .spyOn(solanaScanner, "scanSolanaTokenLive")
      .mockResolvedValue(liveScan);
    const firstCallerDiscordId = `first-pnl-caller-${suffix}`;
    const firstAutoCaDiscordId = `first-auto-ca-${suffix}`;
    const viewerDiscordId = `pnl-viewer-${suffix}`;
    const guildId = `pnl-first-caller-guild-${suffix}`;
    const scanOnlyAvatarUrl = `https://cdn.discordapp.com/avatars/${discordUserId}/avatar.png`;
    const avatarUrl = `https://cdn.discordapp.com/avatars/${firstCallerDiscordId}/avatar.png`;
    const firstCallerUsername = `first_pnl_${suffix}`;
    const firstAutoCaUsername = `first_auto_ca_${suffix}`;
    const firstAutoCaAvatarUrl = `https://cdn.discordapp.com/avatars/${firstAutoCaDiscordId}/avatar.png`;
    const cardSpy = vi
      .spyOn(pnlCard, "generatePnlCardImage")
      .mockResolvedValue(Buffer.from("pnl-card-test"));
    const historyEndTimeSec = Math.floor(Date.now() / 1000);
    const historySpy = vi
      .spyOn(marketChart, "getPnlMarketCapCandles")
      .mockResolvedValue({
        candles: [
          {
            timeSec: historyEndTimeSec - 1,
            open: 6_900,
            high: 8_900,
            low: 6_800,
            close: 8_500,
          },
        ],
        startTimeSec: historyEndTimeSec - 48 * 60 * 60,
        endTimeSec: historyEndTimeSec,
      });
    const restoreCardSpy = () => cardSpy.mockRestore();
    vi.stubEnv("SOLANA_TRACKER_API_KEY", "");
    vi.stubEnv("SCANNY_PUBLIC_URL", "");
    vi.stubEnv("SESSION_SECRET", "local-card-test-secret".repeat(2));

    try {
      await db.insert(tokenScansTable).values([
        {
          mint,
          symbol: "TEST",
          name: "Test Token",
          priceUsd: 0.01,
          marketCapUsd: 6_900,
          liquidityUsd: 2_000,
          scannedByDiscordId: discordUserId,
          scannedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
          rawSnapshot: {
            _botContext: {
              guildId: "default-guild",
              discordUserId,
              username: "scan_only_test",
              displayName: "Scan Only Test",
              avatarUrl: scanOnlyAvatarUrl,
            },
          },
        },
        {
          mint,
          symbol: "TEST",
          name: "Test Token",
          priceUsd: 0.0105,
          marketCapUsd: 6_200,
          liquidityUsd: 3_000,
          scannedByDiscordId: discordUserId,
          scannedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        },
      ]);

      const result = await executeDiscordCommand("/pnl", {
        discordUserId,
        username: "scan_only_test",
        displayName: "Scan Only Test",
      });

      expect(scanSpy).toHaveBeenCalledWith(mint);
      expect(result.data?.source).toBe("scan");
      expect(result.data?.currentMultiplier).toBeCloseTo(4_700 / 6_900);
      expect(result.data?.athMultiplier).toBeCloseTo(8_900 / 6_900);
      expect(result.data?.netReturnPct).toBeLessThan(0);
      expect(result.xShareUrl).toBeDefined();
      const scanShareDraft = await readShareDraft(result.xShareUrl!);
      expect(scanShareDraft.searchParams.get("text")).toBe(
        "I just scanned $TEST at $6.90K MC. Now $4.70K MC (0.68x from entry, -31.9%).",
      );
      const scanPreviewUrl = new URL(scanShareDraft.searchParams.get("url")!);
      expect(scanPreviewUrl.origin).toBe("https://scanny.cash");
      expect(scanPreviewUrl.pathname).toMatch(/^\/api\/share\/pnl\//);
      expect(result.data?.priceCurrentMultiplier).toBeCloseTo(1.08);
      expect(result.data?.firstCallerUsername).toBe("scan_only_test");
      expect(result.embed?.description).toContain("First scanned at");
      expect(result.embed?.description).toContain("by @scan_only_test");
      expect(result.content).toBeUndefined();
      expect(result.data?.peakMarketCapUsd).toBe(8_900);
      expect(result.data?.peakSource).toBe("historical-market-cap-chart");
      expect(historySpy).toHaveBeenCalledWith(
        mint,
        expect.any(String),
        undefined,
      );
      expect(result.imageAttachment).toBeDefined();
      expect(cardSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          caller: "Scan Only Test (@scan_only_test)",
          referralCode: "scan_only_test",
          callerAvatarUrl: scanOnlyAvatarUrl,
          peakLabel: "Peak",
          peakMarketCap: "$8.90K",
        }),
        { format: "png" },
      );

      const [caller] = await db
        .select()
        .from(callersTable)
        .where(eq(callersTable.discordUserId, discordUserId));
      const calls = await db
        .select()
        .from(callsTable)
        .where(eq(callsTable.callerId, caller!.id));
      expect(calls).toHaveLength(0);

      const firstCallerAt = new Date(Date.now() - 1_000);
      const calledAt = new Date();
      const [firstCaller] = await db
        .insert(callersTable)
        .values({
          discordUserId: firstCallerDiscordId,
          username: firstCallerUsername,
          displayName: "First PnL Caller",
          guildId,
        })
        .returning();
      await db.insert(tokenScansTable).values({
        mint,
        symbol: "TEST",
        name: "Test Token",
        priceUsd: 0.01,
        marketCapUsd: 10_000,
        liquidityUsd: 2_000,
        scannedByDiscordId: firstCallerDiscordId,
        channelId: "first-call-channel",
        scannedAt: firstCallerAt,
        rawSnapshot: {
          _botContext: {
            guildId,
            discordUserId: firstCallerDiscordId,
            avatarUrl,
          },
        },
      });
      await db.insert(callsTable).values({
        callerId: firstCaller!.id,
        mint,
        symbol: "TEST",
        name: "Test Token",
        guildId,
        channelId: "first-call-channel",
        entryPriceUsd: 0.01,
        entryMarketCapUsd: 10_000,
        currentPriceUsd: 0.01,
        currentMarketCapUsd: 10_000,
        athPriceUsd: 0.01,
        athMarketCapUsd: 10_000,
        calledAt,
      });
      const sharedResult = await executeDiscordCommand(`/pnl ${mint}`, {
        discordUserId: viewerDiscordId,
        username: "pnl_viewer",
        displayName: "PnL Viewer",
        guildId,
      });

      expect(sharedResult.data?.source).toBe("call");
      expect((await readShareDraft(sharedResult.xShareUrl!)).searchParams.get("text")).toMatch(
        /^I just called \$TEST at /,
      );
      expect(sharedResult.data?.firstCallerUsername).toBe(firstCallerUsername);
      expect(sharedResult.embed?.description).toContain(
        `by @${firstCallerUsername}`,
      );
      expect(sharedResult.embed?.description).not.toContain("@pnl_viewer");
      expect(cardSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          caller: `First PnL Caller (@${firstCallerUsername})`,
          referralCode: firstCallerUsername,
          callerAvatarUrl: avatarUrl,
        }),
        { format: "png" },
      );
      const [viewerCaller] = await db
        .select()
        .from(callersTable)
        .where(eq(callersTable.discordUserId, viewerDiscordId));
      expect(viewerCaller).toBeUndefined();

      await db.insert(tokenScansTable).values({
        mint,
        symbol: "TEST",
        name: "Test Token",
        priceUsd: 0.009,
        marketCapUsd: 5_000,
        liquidityUsd: 2_000,
        guildId,
        scannedByDiscordId: firstAutoCaDiscordId,
        channelId: "first-auto-ca-channel",
        scannedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
        rawSnapshot: {
          _botAttribution: {
            kind: "chat-ca",
            guildId,
            username: firstAutoCaUsername,
            avatarUrl: firstAutoCaAvatarUrl,
          },
        },
      });
      const autoCaResult = await executeDiscordCommand(`/pnl ${mint}`, {
        discordUserId: viewerDiscordId,
        username: "pnl_viewer",
        displayName: "PnL Viewer",
        guildId,
      });
      expect(autoCaResult.data?.source).toBe("scan");
      expect(autoCaResult.data?.firstCallerUsername).toBe(firstAutoCaUsername);
      expect(autoCaResult.embed?.description).toContain(
        `by @${firstAutoCaUsername}`,
      );
      expect(cardSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          caller: `${firstAutoCaUsername} (@${firstAutoCaUsername})`,
          referralCode: firstAutoCaUsername,
          callerAvatarUrl: firstAutoCaAvatarUrl,
        }),
        { format: "png" },
      );
    } finally {
      restoreCardSpy();
      historySpy.mockRestore();
      scanSpy.mockRestore();
      vi.unstubAllEnvs();
      await db
        .delete(tokenScansTable)
        .where(eq(tokenScansTable.scannedByDiscordId, discordUserId));
      await db
        .delete(tokenScansTable)
        .where(eq(tokenScansTable.scannedByDiscordId, firstCallerDiscordId));
      await db
        .delete(tokenScansTable)
        .where(eq(tokenScansTable.scannedByDiscordId, firstAutoCaDiscordId));
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, discordUserId));
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, firstCallerDiscordId));
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, viewerDiscordId));
    }
  });

  function makeGroupScan(
    mint: string,
    priceUsd: number,
    marketCapUsd: number,
  ): LiveTokenAnalytics {
    return {
      mint,
      symbol: "MULTI",
      name: "Multi Group Token",
      pairAddress: null,
      dexId: "test",
      priceUsd,
      marketCapUsd,
      fdvUsd: marketCapUsd,
      liquidityUsd: 10_000,
      volume5mUsd: 0,
      volume1hUsd: 0,
      volume6hUsd: 0,
      volume24hUsd: 0,
      priceChange5m: 0,
      priceChange1h: 0,
      priceChange6h: 0,
      priceChange24h: 0,
      buys5m: null,
      sells5m: null,
      buys24h: 0,
      sells24h: 0,
      top10HolderPct: null,
      solanaTrackerMetrics: null,
      analyticsWarning: null,
      riskScore: null,
      riskLevel: "low",
      riskFlags: [],
      mintAuthorityRevoked: null,
      freezeAuthorityRevoked: null,
      lpBurnedPct: null,
      isPumpFun: false,
      pairCreatedAt: null,
      imageUrl: null,
      links: {
        chart: "https://www.geckoterminal.com/solana/tokens/multi",
        birdeye: "https://birdeye.so",
        solscan: "https://solscan.io",
        rugcheck: "https://rugcheck.xyz",
        pumpfun: "https://pump.fun",
        photon: "https://photon-sol.tinyastro.io",
      },
      dataSources: ["test"],
      fetchedAt: new Date().toISOString(),
    };
  }

  it.each(["group", "supergroup"])("keeps Telegram %s card views out of the viewer's calls and personal scans", async (type) => {
    const chat = { id: -Date.now(), type };
    const guildId = `telegram:${chat.id}`;
    const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const author = { discordUserId: `telegram:${-chat.id}`, username: "author", guildId, channelId: guildId };
    const from = { id: -chat.id + 1, first_name: "Viewer", username: "viewer" };
    const viewer = { discordUserId: `telegram:${from.id}`, username: from.username, guildId, channelId: guildId };
    const request = vi.fn(async () => Response.json({ ok: true, result: { message_id: 12 } }));
    vi.stubGlobal("fetch", request);
    vi.stubEnv("PRIVATE_TRADER_WEBHOOK_URL", "");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    vi.stubEnv("SESSION_SECRET", "local-card-test-secret".repeat(2));
    vi.spyOn(cardShareLinks, "createCardShareRedirectUrl").mockResolvedValue("https://example.test/share");
    vi.spyOn(solanaScanner, "scanSolanaTokenLive")
      .mockResolvedValueOnce(makeGroupScan(mint, 0.01, 10_000))
      .mockResolvedValueOnce(makeGroupScan(mint, 0.02, 20_000))
      .mockResolvedValue(makeGroupScan(mint, 0.012, 12_000));
    vi.spyOn(marketChart, "getPnlMarketCapCandles").mockResolvedValue(null);
    vi.spyOn(pnlCard, "generatePnlCardImage").mockResolvedValue(Buffer.from("card"));
    const status = async (ctx: typeof author) => (await executeDiscordCommand("/callstatus", ctx)).data?.summary;
    try {
      await executeDiscordCommand(mint, author);
      expect(await status(viewer)).toMatchObject({ totalCalls: 0, recent: [] });
      for (const action of ["refresh", "refresh", "pnl"]) {
        await handleTelegramCallbackQuery("offline", {
          id: action, from, data: `${action}:${mint}`, message: { chat, message_id: 11 },
        });
        expect(await status(viewer)).toMatchObject({ totalCalls: 0, recent: [] });
        expect(await getPersonalScanTracking(viewer.discordUserId, mint, guildId)).toBeNull();
      }
      const observations = await db.select().from(tokenScansTable)
        .where(eq(tokenScansTable.guildId, guildId));
      expect(observations.filter(row => row.scannedByDiscordId === null)).toHaveLength(3);
      expect(JSON.stringify(observations)).not.toContain(viewer.discordUserId);
      expect(JSON.stringify(request.mock.calls)).toContain("@author");
      expect(pnlCard.generatePnlCardImage).toHaveBeenCalledWith(
        expect.objectContaining({ referralCode: "author", peakMultiplier: "2.00" }), expect.anything(),
      );
      expect((await executeDiscordCommand("/pnl", viewer)).content).toContain("no scanned coins");
      expect(await status(author)).toMatchObject({ totalCalls: 1 });
      await executeDiscordCommand(`/scan ${mint}`, viewer);
      expect(await status(viewer)).toMatchObject({ totalCalls: 1 });
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      await db.delete(tokenScansTable).where(eq(tokenScansTable.guildId, guildId));
      for (const ctx of [author, viewer]) {
        await db.delete(callersTable).where(eq(callersTable.discordUserId, ctx.discordUserId));
      }
    }
  });

  it("isolates calls, entry prices, PnL attribution, wallets, and qualification per group", async () => {
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`
      .replaceAll("0", "2")
      .replaceAll("1", "3");
    const mint = `${suffix}${"B".repeat(Math.max(1, 32 - suffix.length))}`.slice(0, 32);
    const sharedUserDiscordId = `multi-group-user-${suffix}`;
    const sharedUsername = `multi_user_${suffix}`;
    const viewerDiscordId = `multi-group-viewer-${suffix}`;
    const autoCaDiscordId = `multi-group-auto-ca-${suffix}`;
    const autoCaChannelId = `auto-ca-channel-${suffix}`;
    const groupA = `group-a-${suffix}`;
    const groupB = `group-b-${suffix}`;
    const groupC = `group-c-${suffix}`;
    const walletA = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

    const makeLiveScan = (priceUsd: number, marketCapUsd: number) =>
      makeGroupScan(mint, priceUsd, marketCapUsd);

    const scanSpy = vi.spyOn(solanaScanner, "scanSolanaTokenLive");
    const cardSpy = vi
      .spyOn(pnlCard, "generatePnlCardImage")
      .mockResolvedValue(Buffer.from("pnl-card-multi-group"));
    vi.stubEnv("SOLANA_TRACKER_API_KEY", "");

    try {
      // User scans coin X in Group A; scans now create caller records.
      scanSpy.mockResolvedValueOnce(makeLiveScan(0.01, 10_000));
      const scanResult = await executeDiscordCommand(`/scan ${mint}`, {
        discordUserId: sharedUserDiscordId,
        username: sharedUsername,
        displayName: "Multi User",
        guildId: groupA,
      });
      expect(scanResult.data?.callId).toBeTypeOf("number");

      // A CA posted as ordinary chat text is also recorded until its author dismisses it.
      scanSpy.mockResolvedValueOnce(makeLiveScan(0.012, 12_000));
      const autoCaResult = await executeDiscordCommand(`Check ${mint}`, {
        discordUserId: autoCaDiscordId,
        username: "auto_ca_user",
        displayName: "Auto CA User",
        guildId: groupA,
        channelId: autoCaChannelId,
      });
      expect(autoCaResult.command).toBe("auto_scan");
      expect(autoCaResult.data?.callId).toBeTypeOf("number");
      expect(autoCaResult.data?.scanId).toBeTypeOf("number");

      const autoCallId = Number(autoCaResult.data?.callId);
      const autoScanId = Number(autoCaResult.data?.scanId);
      const [autoCall] = await db
        .select()
        .from(callsTable)
        .where(eq(callsTable.id, autoCallId));
      const [autoScan] = await db
        .select()
        .from(tokenScansTable)
        .where(eq(tokenScansTable.id, autoScanId));
      expect(autoCall?.channelId).toBe(autoCaChannelId);
      expect(autoScan?.scannedByDiscordId).toBe(autoCaDiscordId);
      expect(
        await deleteDismissedScanHistoryEntry({
          scanId: autoScanId,
          mint,
          discordUserId: autoCaDiscordId,
          channelId: autoCaChannelId,
          callId: autoCallId,
        }),
      ).toBe(true);

      // Same user calls coin X at $15k MC in Group B
      scanSpy.mockResolvedValueOnce(makeLiveScan(0.015, 15_000));
      await executeDiscordCommand(`/scan ${mint}`, {
        discordUserId: sharedUserDiscordId,
        username: sharedUsername,
        displayName: "Multi User",
        guildId: groupB,
      });

      // Coin is now at $30k MC — check /pnl in Group A, Group B, and Group C
      scanSpy.mockResolvedValueOnce(makeLiveScan(0.03, 30_000));
      const pnlA = await executeDiscordCommand(`/pnl ${mint}`, {
        discordUserId: viewerDiscordId,
        username: "viewer_a",
        displayName: "Viewer A",
        guildId: groupA,
      });
      expect(pnlA.data?.source).toBe("call");
      expect(pnlA.data?.entryMarketCapUsd).toBe(10_000);
      expect(pnlA.data?.currentMultiplier).toBeCloseTo(3);
      expect(pnlA.data?.firstCallerUsername).toBe(sharedUsername);

      scanSpy.mockResolvedValueOnce(makeLiveScan(0.03, 30_000));
      const pnlB = await executeDiscordCommand(`/pnl ${mint}`, {
        discordUserId: viewerDiscordId,
        username: "viewer_b",
        displayName: "Viewer B",
        guildId: groupB,
      });
      expect(pnlB.data?.source).toBe("call");
      expect(pnlB.data?.entryMarketCapUsd).toBe(15_000);
      expect(pnlB.data?.currentMultiplier).toBeCloseTo(2);
      expect(pnlB.data?.firstCallerUsername).toBe(sharedUsername);

      // Group C has no call or scan for this coin — must not leak from Group A or B
      const pnlC = await executeDiscordCommand(`/pnl ${mint}`, {
        discordUserId: viewerDiscordId,
        username: "viewer_c",
        displayName: "Viewer C",
        guildId: groupC,
      });
      expect(pnlC.content).toContain("No scan or call is saved for that mint in this group");

      // Setting payout wallet in Group A does not set it in Group B
      await executeDiscordCommand(`/wallet ${walletA}`, {
        discordUserId: sharedUserDiscordId,
        username: sharedUsername,
        displayName: "Multi User",
        guildId: groupA,
      });
      const walletCheckB = await executeDiscordCommand("/wallet", {
        discordUserId: sharedUserDiscordId,
        username: sharedUsername,
        displayName: "Multi User",
        guildId: groupB,
      });
      expect(walletCheckB.content).toContain("No payout wallet is set");

      // Add 9 more winning calls in Group A so user auto-certifies in Group A only
      const [identity] = await db
        .select()
        .from(callersTable)
        .where(eq(callersTable.discordUserId, sharedUserDiscordId));
      await db.insert(callsTable).values(
        Array.from({ length: 9 }, (_, i) => ({
          callerId: identity!.id,
          mint: `GroupACall${i}${suffix}${"C".repeat(20)}`.slice(0, 32),
          symbol: `GA${i}`,
          name: `Group A Coin ${i}`,
          guildId: groupA,
          channelId: "#alpha-calls",
          entryPriceUsd: 0.01,
          entryMarketCapUsd: 10_000,
          currentPriceUsd: 0.02,
          currentMarketCapUsd: 20_000,
          athPriceUsd: 0.02,
          athMarketCapUsd: 20_000,
          currentMultiplier: 2,
          athMultiplier: 2,
          netReturnPct: 100,
          isFirstCall: true,
          triggeredVaultBuy: false,
        })),
      );

      const hitRateA = await executeDiscordCommand("/status", {
        discordUserId: sharedUserDiscordId,
        username: sharedUsername,
        displayName: "Multi User",
        guildId: groupA,
      });
      const hitRateB = await executeDiscordCommand("/status", {
        discordUserId: sharedUserDiscordId,
        username: sharedUsername,
        displayName: "Multi User",
        guildId: groupB,
      });
      expect(hitRateA.embed?.description).toContain("CERTIFIED");
      expect(hitRateB.embed?.description).toContain("UNQUALIFIED");
    } finally {
      cardSpy.mockRestore();
      scanSpy.mockRestore();
      vi.unstubAllEnvs();
      await db
        .delete(tokenScansTable)
        .where(eq(tokenScansTable.mint, mint));
      await db.delete(callsTable).where(eq(callsTable.mint, mint));
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, sharedUserDiscordId));
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, autoCaDiscordId));
      await db
        .delete(callersTable)
        .where(eq(callersTable.discordUserId, viewerDiscordId));
    }
  });

  it("calculates current and best multipliers with a readable call age", () => {
    const pnl = calculateCallPnl(1, 307, 250);

    expect(pnl?.currentMultiplier).toBe(307);
    expect(pnl?.athMultiplier).toBe(307);
    expect(pnl?.netReturnPct).toBe(30_600);
    expect(calculateCallPnl(0, 2, 1)).toBeNull();
    expect(formatCallAge((3 * 24 + 2) * 60 * 60 * 1000)).toBe("3d, 2h");
  });

  it("shows the full CA in a copy-friendly private response", () => {
    const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    expect(formatCopyCaReply(mint)).toBe(mint);
  });
});

describe("shareable PnL cards", () => {
  it("builds a Discord X share button without changing the card content", () => {
    const url = "https://x.com/intent/tweet?text=sample";
    const row = createPnlShareActionRow(url);
    expect(row?.toJSON().components).toEqual([
      expect.objectContaining({
        label: "Share on X",
        style: 5,
        url,
      }),
    ]);
    expect(createPnlShareActionRow()).toBeUndefined();
  });

  it("uses the highest chart candle across the full scan-to-card interval", () => {
    const peak = getPeakMarketCapWithinInterval(
      [
        { timeSec: 99, open: 1, high: 900_000, low: 1, close: 1 },
        { timeSec: 100, open: 1, high: 689_000, low: 1, close: 1 },
        { timeSec: 150, open: 1, high: 507_000, low: 1, close: 1 },
        { timeSec: 200, open: 1, high: 450_000, low: 1, close: 1 },
        { timeSec: 201, open: 1, high: 999_000, low: 1, close: 1 },
      ],
      100,
      200,
    );

    expect(peak).toBe(689_000);
  });

  it("requests historical market-cap candles starting at the tracked scan time", async () => {
    const fetchMock = vi.fn(async (_input: string | URL) =>
      new Response(
        JSON.stringify({
          oclhv: [
            {
              time: Math.floor(Date.now() / 1000),
              open: 400_000,
              high: 689_000,
              low: 390_000,
              close: 500_000,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const mint = "9pxxZhzPLxn8ANm5oYd5zeMMBnW6K6uLWqHTTwGCpump";
    const firstTrackingStart = new Date(Date.now() - 60 * 60 * 1000);
    const secondTrackingStart = new Date(Date.now() - 30 * 60 * 1000);

    vi.stubEnv("SOLANA_TRACKER_API_KEY", "test-api-key");
    vi.stubGlobal("fetch", fetchMock);
    try {
      const firstChart = await getPnlMarketCapCandles(
        mint,
        firstTrackingStart.toISOString(),
      );
      const secondChart = await getPnlMarketCapCandles(
        mint,
        secondTrackingStart.toISOString(),
      );

      expect(firstChart?.candles[0]?.high).toBe(689_000);
      expect(secondChart?.candles[0]?.high).toBe(689_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const firstUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
      const secondUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
      expect(firstUrl.searchParams.get("time_from")).toBe(
        String(Math.floor(firstTrackingStart.getTime() / 1000)),
      );
      expect(secondUrl.searchParams.get("time_from")).toBe(
        String(Math.floor(secondTrackingStart.getTime() / 1000)),
      );
      expect(firstUrl.searchParams.get("marketCap")).toBe("true");
      expect(firstUrl.searchParams.get("removeOutliers")).toBe("false");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("normalizes common token image URLs and rejects unsafe hosts", () => {
    expect(normalizeTokenImageUrl("ipfs://QmTokenImage/logo.png")?.href).toBe(
      "https://ipfs.io/ipfs/QmTokenImage/logo.png",
    );
    expect(normalizeTokenImageUrl("ar://TokenImageId/logo.png")?.href).toBe(
      "https://arweave.net/TokenImageId/logo.png",
    );
    expect(
      normalizeTokenImageUrl(
        "https://assets.geckoterminal.com/token/logo.png?width=800&format=auto",
      )?.href,
    ).toBe("https://assets.geckoterminal.com/token/logo.png?width=800&format=auto");
    expect(
      normalizeTokenImageUrl(
        "https://image.solanatracker.io/proxy?url=https%3A%2F%2Farweave.net%2Fabc",
      )?.href,
    ).toBe(
      "https://image.solanatracker.io/proxy?url=https%3A%2F%2Farweave.net%2Fabc",
    );
    expect(normalizeTokenImageUrl("http://ipfs.io/ipfs/QmTokenImage")).toBeNull();
    expect(normalizeTokenImageUrl("https://127.0.0.1/private.png")).toBeNull();
    expect(normalizeTokenImageUrl("https://images.example.com/logo.png")).toBeNull();
  });

  it("loads token images from IPFS through an allowed HTTPS redirect", async () => {
    const imageFixture = await readFile(
      resolve(process.cwd(), "assets/pnl-card-background.jpg"),
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            location: "https://gateway.pinata.cloud/ipfs/token/logo.jpg",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(imageFixture, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const image = await generatePnlCardImage({
        tokenName: "Token",
        tokenSymbol: "TKN",
        tokenImageUrl: "ipfs://QmTokenImage/logo.jpg",
        peakMultiplier: "2.00",
        entryMarketCap: "$10K",
        currentMarketCap: "$20K",
        peakMarketCap: "$25K",
        trackingLabel: "Called",
        callAge: "1h",
        caller: "Caller (@caller)",
        referralCode: "caller",
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(image.readUInt32BE(16)).toBe(1200);
      expect(image.readUInt32BE(20)).toBe(675);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("retries one transient token-image error and falls back after oversized data", async () => {
    const imageFixture = await readFile(
      resolve(process.cwd(), "assets/pnl-card-background.jpg"),
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("temporarily unavailable", { status: 503 }),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.alloc(2_000_001), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(imageFixture, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const image = await generatePnlCardImage({
        tokenName: "Token",
        tokenSymbol: "TKN",
        tokenImageUrl: "https://image.solanatracker.io/token.png",
        tokenFallbackImageUrl: "https://assets.geckoterminal.com/token/logo.jpg",
        peakMultiplier: "2.00",
        entryMarketCap: "$10K",
        currentMarketCap: "$20K",
        peakMarketCap: "$25K",
        trackingLabel: "Called",
        callAge: "1h",
        caller: "Caller (@caller)",
        referralCode: "caller",
      });

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(image.subarray(0, 8)).toEqual(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("prefers Solana Tracker metadata image and falls back across WebP or failed responses", async () => {
    const imageFixture = await readFile(
      resolve(process.cwd(), "assets/pnl-card-background.jpg"),
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(Buffer.from("RIFF\x00\x00\x00\x00WEBP"), {
          status: 200,
          headers: { "content-type": "image/webp" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("not found", {
          status: 404,
          headers: { "content-type": "text/plain" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(imageFixture, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const image = await generatePnlCardImage({
        tokenName: "Token",
        tokenSymbol: "TKN",
        tokenMint: "So11111111111111111111111111111111111111112",
        tokenImageUrl: "https://image.solanatracker.io/proxy?url=https%3A%2F%2Farweave.net%2Fabc",
        tokenFallbackImageUrl: "https://assets.geckoterminal.com/token/logo.png?format=auto",
        peakMultiplier: "2.00",
        entryMarketCap: "$10K",
        currentMarketCap: "$20K",
        peakMarketCap: "$25K",
        trackingLabel: "Called",
        callAge: "1h",
        caller: "Caller (@caller)",
        referralCode: "caller",
      });

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect((fetchMock.mock.calls[0]?.[0] as URL).href).toBe(
        "https://image.solanatracker.io/proxy?url=https%3A%2F%2Farweave.net%2Fabc",
      );
      expect((fetchMock.mock.calls[1]?.[0] as URL).href).toBe(
        "https://assets.geckoterminal.com/token/logo.png?format=auto",
      );
      expect((fetchMock.mock.calls[2]?.[0] as URL).href).toBe(
        "https://tokens.carbium.io/img/So11111111111111111111111111111111111111112",
      );
      expect(image.readUInt32BE(16)).toBe(1200);
      expect(image.readUInt32BE(20)).toBe(675);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("builds a rounded 45-candle market-cap chart with wicks", () => {
    const chartStartTimeSec = 1_998_000;
    const chartEndTimeSec = chartStartTimeSec + 45 * 60;
    const candles = normalizePnlCandles(
      [
        {
          timeSec: chartStartTimeSec + 120,
          open: 1,
          high: 1.25,
          low: 0.9,
          close: 1.1,
        },
        {
          timeSec: chartEndTimeSec - 60,
          open: 1.1,
          high: 1.4,
          low: 1.05,
          close: 1.3,
        },
      ],
      chartStartTimeSec,
      chartEndTimeSec,
    );

    expect(candles).toHaveLength(45);
    expect(candles[0]?.open).toBe(1);
    expect(candles[2]?.close).toBe(1.1);
    expect(candles[44]?.close).toBe(1.3);
    const chart = buildPnlCandlestickChartMarkup(
      candles,
      chartStartTimeSec,
      chartEndTimeSec,
    );
    expect(chart.match(/<rect /g)).toHaveLength(45);
    expect(chart.match(/<line /g)).toHaveLength(45);
    expect(chart).toContain('rx="4"');
    expect(chart).toContain('stroke-linecap="round"');
    expect(chart).not.toContain("<text");
  });

  it("merges pre-migration bonding-curve candles ahead of straddling post-migration buckets", () => {
    const migratedAtSec = 1_797_550_649;
    const merged = mergePreAndPostMigrationCandles(
      [
        {
          timeSec: 1_797_550_630,
          open: 1_569,
          high: 21_436,
          low: 1_569,
          close: 20_880,
        },
      ],
      [
        {
          timeSec: 1_797_550_560, // 3m bucket straddling migration
          open: 40_683,
          high: 82_399,
          low: 27_108,
          close: 82_231,
        },
        {
          timeSec: 1_797_550_820,
          open: 82_231,
          high: 90_000,
          low: 70_000,
          close: 75_000,
        },
      ],
      migratedAtSec,
      180,
    );

    expect(merged).toHaveLength(3);
    expect(merged[0]?.open).toBe(1_569);
    expect(merged[1]?.timeSec).toBe(migratedAtSec);
    expect(merged[1]?.close).toBe(82_231);
    const normalized = normalizePnlCandles(
      merged,
      1_797_550_630,
      1_797_550_630 + 45 * 180,
    );
    expect(normalized[0]?.open).toBe(1_569);
    expect(normalized[0]?.low).toBe(1_569);
    expect(normalized[0]?.close).toBe(82_231);
  });

  it("renders the selected PnL card background with long token names", async () => {
    const currentMinute = Math.floor(Date.now() / 60_000) * 60;
    const chartStartTimeSec = currentMinute - 44 * 60;
    const chartEndTimeSec = currentMinute;
    const candles = Array.from({ length: 45 }, (_, index) => {
      const open = 42_000 + index * 950;
      const close = open + (index % 2 === 0 ? 360 : -240);
      return {
        timeSec: currentMinute - (44 - index) * 60,
        open,
        high: Math.max(open, close) + 190,
        low: Math.min(open, close) - 170,
        close,
      };
    });
    const cardData = {
      tokenName: "A token name long enough to be safely shortened on the card",
      tokenSymbol: "LONGTICKER",
      peakMultiplier: "8.20",
      entryMarketCap: "$42.00K",
      currentMarketCap: "$76.20K",
      peakMarketCap: "$344.40K",
      trackingLabel: "Called",
      callAge: "2d, 3h",
      caller: "A caller with a long display name (@long_caller_name)",
      referralCode: "long_caller_name",
      candles,
      chartStartTimeSec,
      chartEndTimeSec,
    };
    const image = await generatePnlCardImage(cardData);
    expect(image.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    expect(image.readUInt32BE(16)).toBe(1200);
    expect(image.readUInt32BE(20)).toBe(675);
  });
});

describe("M2: Caller Certification Gate & Leaderboards", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const hourMs = 60 * 60 * 1000;
  const dayMs = 24 * hourMs;

  function makeCalls(
    count: number,
    opts: { ageHours?: number; winCount: number; winRet?: number; lossRet?: number },
  ) {
    const ageHours = opts.ageHours ?? 48;
    const winRet = opts.winRet ?? 45;
    const lossRet = opts.lossRet ?? -20;
    return Array.from({ length: count }, (_, idx) => {
      const isWin = idx < opts.winCount;
      const ret = isWin ? winRet : lossRet;
      const mult = Number((1 + ret / 100).toFixed(2));
      return {
        calledAt: new Date(now.getTime() - ageHours * hourMs),
        netReturnPct: ret,
        currentMultiplier: mult,
        athMultiplier: isWin ? Number((mult + 0.5).toFixed(2)) : 1.05,
        entryMarketCapUsd: 10_000,
        athMarketCapUsd: isWin
          ? 10_000 * Number((mult + 0.5).toFixed(2))
          : 10_500,
      };
    });
  }

  it("passes with 10 all-time calls and exactly 60% reaching a 1.5x peak", () => {
    const calls = makeCalls(10, { ageHours: 12, winCount: 6, winRet: 40, lossRet: -20 });
    const res = evaluateCallerCertification(calls);
    expect(res.totalCallsCount).toBe(10);
    expect(res.positiveCallsCount).toBe(6);
    expect(res.hitRatePct).toBe(60);
    expect(res.meetsAllAutomatedCriteria).toBe(true);
    expect(res.failureReasons).toHaveLength(0);
  });

  it("counts calls regardless of age or timeframe", () => {
    const calls = makeCalls(10, { ageHours: 40 * 24, winCount: 6 });
    const res = evaluateCallerCertification(calls);
    expect(res.totalCallsCount).toBe(10);
    expect(res.meetsAllAutomatedCriteria).toBe(true);
    expect(res.meetsCallCount).toBe(true);
    expect(res.meetsHitRate).toBe(true);
  });

  it("requires at least 10 calls and a 60% net-positive hit rate", () => {
    const tooFew = evaluateCallerCertification(
      makeCalls(9, { winCount: 9 }),
    );
    expect(tooFew.meetsCallCount).toBe(false);
    expect(tooFew.meetsAllAutomatedCriteria).toBe(false);

    const lowHit = evaluateCallerCertification(makeCalls(10, { winCount: 5 }));
    expect(lowHit.meetsHitRate).toBe(false);
    expect(lowHit.meetsAllAutomatedCriteria).toBe(false);
  });

  it("counts a hit only when the call's peak reaches at least 1.5x", () => {
    const res = evaluateCallerCertification([
      {
        netReturnPct: 49,
        currentMultiplier: 1.49,
        athMultiplier: 2,
        entryMarketCapUsd: 10_000,
        athMarketCapUsd: 14_900,
      },
      {
        netReturnPct: -20,
        currentMultiplier: 0.8,
        athMultiplier: 1.2,
        entryMarketCapUsd: 10_000,
        athMarketCapUsd: 15_000,
      },
    ]);

    expect(res.positiveCallsCount).toBe(1);
    expect(res.hitRatePct).toBe(50);
  });

  it("does not require positive aggregate returns if hit rate passes", () => {
    const calls = makeCalls(10, { winCount: 6, winRet: 5, lossRet: -40 });
    const res = evaluateCallerCertification(calls);
    expect(res.hitRatePct).toBe(60);
    expect(res.aggregateReturnPct).toBeLessThan(0);
    expect(res.meetsAllAutomatedCriteria).toBe(true);
  });

  it("ranks callers accurately on the leaderboard", () => {
    const makeCaller = (
      id: number,
      username: string,
      status: string,
    ): GroupCaller => ({
      id,
      callerId: id,
      discordUserId: String(id),
      username,
      displayName: username,
      avatarUrl: null,
      guildId: "g1",
      payoutWallet: null,
      certificationStatus: status,
      certifiedAt: null,
      certifiedBy: null,
      certificationNotes: null,
      createdAt: now,
      updatedAt: now,
    });

    const toDbCalls = (callerId: number, inputs: ReturnType<typeof makeCalls>): Call[] =>
      inputs.map((c, idx) => ({
        id: callerId * 100 + idx,
        callerId,
        mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        symbol: "BONK",
        name: "Bonk",
        guildId: "g1",
        channelId: "#alpha",
        messageId: null,
        entryPriceUsd: 0.01,
        entryMarketCapUsd: 100000,
        currentPriceUsd: 0.01 * c.currentMultiplier,
        currentMarketCapUsd: 100000 * c.currentMultiplier,
        athPriceUsd: 0.01 * c.athMultiplier,
        athMarketCapUsd: 100000 * c.athMultiplier,
        currentMultiplier: c.currentMultiplier,
        athMultiplier: c.athMultiplier,
        netReturnPct: c.netReturnPct,
        isFirstCall: true,
        triggeredVaultBuy: false,
        calledAt: new Date(now.getTime() - 3 * dayMs),
        lastUpdatedAt: now,
      }));

    const lb = buildLeaderboard(
      [
        {
          caller: makeCaller(1, "low_hit", "unqualified"),
          calls: toDbCalls(1, makeCalls(10, { winCount: 4 })),
        },
        {
          caller: makeCaller(2, "top_hit", "certified"),
          calls: toDbCalls(2, makeCalls(30, { winCount: 24 })),
        },
      ],
      { timeframe: "30d", sortBy: "hitRate", now },
    );

    expect(lb[0]!.caller.username).toBe("top_hit");
    expect(lb[0]!.rank).toBe(1);
    expect(lb[0]!.hitRatePct).toBe(80);
    expect(lb[1]!.caller.username).toBe("low_hit");

    const efficiencyRanked = buildLeaderboard(
      [
        {
          caller: makeCaller(3, "more_calls", "unqualified"),
          calls: toDbCalls(3, makeCalls(160, { winCount: 12 })),
        },
        {
          caller: makeCaller(4, "fewer_calls", "unqualified"),
          calls: toDbCalls(4, makeCalls(159, { winCount: 12 })),
        },
      ],
      { timeframe: "all", sortBy: "hitRate", now },
    );
    expect(efficiencyRanked[0]!.caller.username).toBe("fewer_calls");
    expect(efficiencyRanked[0]!.hitRatePct).toBe(7.55);
    expect(efficiencyRanked[1]!.hitRatePct).toBe(7.5);

    const olderCalls = toDbCalls(
      5,
      makeCalls(160, { ageHours: 24, winCount: 12 }),
    ).map((call) => ({
      ...call,
      calledAt: new Date(now.getTime() - 45 * dayMs),
    }));
    const defaultTimeframe = buildLeaderboard([
      {
        caller: makeCaller(5, "all_time_default", "unqualified"),
        calls: olderCalls,
      },
    ]);
    expect(defaultTimeframe[0]!.totalCalls).toBe(160);
  });
});
