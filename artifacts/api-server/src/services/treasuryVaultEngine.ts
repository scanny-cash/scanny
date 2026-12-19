import { db } from "@workspace/db";
import {
  callersTable,
  callsTable,
  callerPayoutsTable,
  certificationAuditLogTable,
  feeSplitsTable,
  treasuryConfigTable,
  vaultPositionsTable,
  vaultsTable,
  type VaultAllocationEntry,
  type VaultPosition,
} from "@workspace/db/schema";
import { and, count, eq, asc, desc, gte, inArray, sql, sum } from "drizzle-orm";
import { getOrCreateCallerGroupProfile } from "./callerGroupService";

export const LAMPORTS_PER_SOL = 1_000_000_000;
export const DEFAULT_CALLER_PROFIT_SHARE_BPS = 2500; // 25.00%

export interface SingleVaultSplitResult {
  grossAmountLamports: number;
  perVaultLamports: number;
  totalDistributedLamports: number;
  carryOutRemainderLamports: number;
}

/**
 * A single vault receives every lamport; no split remainder is carried forward.
 */
export function computeSingleVaultFeeSplit(
  grossAmountLamports: number,
): SingleVaultSplitResult {
  if (!Number.isInteger(grossAmountLamports) || grossAmountLamports <= 0) {
    throw new Error(
      "grossAmountLamports must be a positive integer in lamports",
    );
  }

  return {
    grossAmountLamports,
    perVaultLamports: grossAmountLamports,
    totalDistributedLamports: grossAmountLamports,
    carryOutRemainderLamports: 0,
  };
}

export interface SimulatedEntryParams {
  availableBalanceLamports: number;
  allocationPerTradeBps: number;
  entryPriceUsd: number;
  solPriceUsd: number;
  slippageBps: number;
  dexFeeBps: number;
  networkFeeLamports: number;
}

export interface SimulatedEntryResult {
  costBasisLamports: number;
  entryFeeLamports: number;
  totalDebitLamports: number;
  tokensAcquired: number;
}

export function computeSimulatedEntry(
  params: SimulatedEntryParams,
): SimulatedEntryResult {
  if (params.entryPriceUsd <= 0 || params.solPriceUsd <= 0) {
    throw new Error("entryPriceUsd and solPriceUsd must be positive");
  }
  if (params.availableBalanceLamports <= params.networkFeeLamports) {
    throw new Error("Insufficient vault balance to cover simulated entry");
  }

  const grossBudget = Math.floor(
    (params.availableBalanceLamports * params.allocationPerTradeBps) / 10_000,
  );
  const feeRateBps = params.slippageBps + params.dexFeeBps;
  const variableFee = Math.round((grossBudget * feeRateBps) / 10_000);
  const entryFeeLamports = variableFee + params.networkFeeLamports;

  if (grossBudget <= entryFeeLamports) {
    throw new Error("Position size too small to cover allocated entry costs");
  }

  const costBasisLamports = grossBudget - entryFeeLamports;
  const totalDebitLamports = costBasisLamports + entryFeeLamports;
  const costBasisUsd =
    (costBasisLamports / LAMPORTS_PER_SOL) * params.solPriceUsd;
  const tokensAcquired = costBasisUsd / params.entryPriceUsd;

  return {
    costBasisLamports,
    entryFeeLamports,
    totalDebitLamports,
    tokensAcquired,
  };
}

export interface SimulatedCloseParams {
  costBasisLamports: number;
  entryFeeLamports: number;
  tokensAcquired: number;
  exitPriceUsd: number;
  solPriceUsd: number;
  slippageBps: number;
  dexFeeBps: number;
  networkFeeLamports: number;
  callerProfitShareBps?: number;
}

export interface SimulatedCloseResult {
  grossProceedsLamports: number;
  exitFeeLamports: number;
  netProceedsBeforePayoutLamports: number;
  realizedNetProfitLamports: number;
  callerPayoutLamports: number;
  vaultRetainedProfitLamports: number;
  vaultCreditLamports: number;
}

/**
 * Computes realized net profit per closed position after all allocated trading costs
 * (entry slippage + DEX fee + network fee + exit slippage + DEX fee + network fee),
 * and calculates the caller's 25% share strictly on positive realized net profit.
 */
export function computeSimulatedCloseAndPayout(
  params: SimulatedCloseParams,
): SimulatedCloseResult {
  if (params.exitPriceUsd < 0 || params.solPriceUsd <= 0) {
    throw new Error("Invalid exitPriceUsd or solPriceUsd");
  }
  const shareBps =
    params.callerProfitShareBps ?? DEFAULT_CALLER_PROFIT_SHARE_BPS;

  const grossProceedsUsd = params.tokensAcquired * params.exitPriceUsd;
  const grossProceedsLamports = Math.round(
    (grossProceedsUsd / params.solPriceUsd) * LAMPORTS_PER_SOL,
  );

  const feeRateBps = params.slippageBps + params.dexFeeBps;
  const exitFeeLamports =
    Math.round((grossProceedsLamports * feeRateBps) / 10_000) +
    params.networkFeeLamports;

  const netProceedsBeforePayoutLamports = Math.max(
    0,
    grossProceedsLamports - exitFeeLamports,
  );

  const totalCostLamports = params.costBasisLamports + params.entryFeeLamports;
  const realizedNetProfitLamports =
    grossProceedsLamports - totalCostLamports - exitFeeLamports;

  let callerPayoutLamports = 0;
  if (realizedNetProfitLamports > 0) {
    callerPayoutLamports = Math.floor(
      (realizedNetProfitLamports * shareBps) / 10_000,
    );
  }

  const vaultRetainedProfitLamports =
    realizedNetProfitLamports - callerPayoutLamports;

  const vaultCreditLamports = Math.max(
    0,
    netProceedsBeforePayoutLamports - callerPayoutLamports,
  );

  return {
    grossProceedsLamports,
    exitFeeLamports,
    netProceedsBeforePayoutLamports,
    realizedNetProfitLamports,
    callerPayoutLamports,
    vaultRetainedProfitLamports,
    vaultCreditLamports,
  };
}

export function lamportsToSol(lamports: number): number {
  return Number((lamports / LAMPORTS_PER_SOL).toFixed(6));
}

export interface CallerEarningsAggregate {
  callerId: number;
  username: string;
  displayName: string;
  payoutLamports: number;
  payoutCount: number;
}

export function rankCallerEarnings(
  rows: CallerEarningsAggregate[],
): Array<CallerEarningsAggregate & { rank: number; payoutSol: number }> {
  return rows
    .filter((row) => Number.isFinite(row.payoutLamports) && row.payoutLamports > 0)
    .sort(
      (a, b) =>
        b.payoutLamports - a.payoutLamports ||
        a.username.localeCompare(b.username),
    )
    .slice(0, 10)
    .map((row, index) => ({
      ...row,
      rank: index + 1,
      payoutSol: lamportsToSol(row.payoutLamports),
    }));
}

export async function getCallerEarningsLeaderboard(options: {
  timeframe?: "7d" | "30d" | "all";
  guildId?: string;
  now?: Date;
} = {}) {
  const timeframe = options.timeframe ?? "30d";
  const now = options.now ?? new Date();
  const cutoff =
    timeframe === "7d"
      ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
      : timeframe === "30d"
        ? new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
        : null;
  const totalPayoutLamports = sum(callerPayoutsTable.payoutLamports);
  const effectiveGuildId = sql<string>`coalesce(${callerPayoutsTable.guildId}, ${callsTable.guildId}, ${callersTable.guildId})`;

  const rows = await db
    .select({
      callerId: callersTable.id,
      guildId: effectiveGuildId,
      username: callersTable.username,
      displayName: callersTable.displayName,
      payoutLamports: totalPayoutLamports,
      payoutCount: count(callerPayoutsTable.id),
    })
    .from(callerPayoutsTable)
    .innerJoin(callersTable, eq(callerPayoutsTable.callerId, callersTable.id))
    .leftJoin(
      vaultPositionsTable,
      eq(callerPayoutsTable.positionId, vaultPositionsTable.id),
    )
    .leftJoin(callsTable, eq(vaultPositionsTable.callId, callsTable.id))
    .where(
      and(
        eq(callerPayoutsTable.status, "simulated_settled"),
        cutoff ? gte(callerPayoutsTable.createdAt, cutoff) : undefined,
        options.guildId ? sql`${effectiveGuildId} = ${options.guildId}` : undefined,
      ),
    )
    .groupBy(
      callersTable.id,
      effectiveGuildId,
      callersTable.username,
      callersTable.displayName,
    );

  return rankCallerEarnings(
    rows.map((row) => ({
      callerId: row.callerId,
      username: row.username,
      displayName: row.displayName,
      payoutLamports: Number(row.payoutLamports ?? 0),
      payoutCount: Number(row.payoutCount),
    })),
  );
}

export async function getOrCreateTreasuryConfig() {
  const existing = await db.select().from(treasuryConfigTable).limit(1);
  if (existing.length > 0) return existing[0]!;

  const [created] = await db
    .insert(treasuryConfigTable)
    .values({
      feeCollectorWallet: "FeeCo11ectorPumpFunTreasuryWa11et11111111111",
      fundingTokenMint: null,
      fundingPlatform: "pump.fun",
      callerProfitShareBps: DEFAULT_CALLER_PROFIT_SHARE_BPS,
      simulatedSlippageBps: 75,
      simulatedDexFeeBps: 25,
      simulatedNetworkFeeLamports: 150_000,
      solPriceUsd: 180,
      undistributedRemainderLamports: 0,
    })
    .returning();
  return created!;
}

export async function ensureSingleVault() {
  return db.transaction(async (tx) => {
    let existing = await tx
      .select()
      .from(vaultsTable)
      .orderBy(asc(vaultsTable.id));

    if (existing.length === 0) {
      await tx
        .insert(vaultsTable)
        .values({
          slug: "vault-1",
          name: "Solana Vault",
          walletAddress: "Vau1tA1phaSo1anaMemecoinTreasury111111111111",
          strategy: "Unified Solana vault (5% per certified call)",
          allocationPerTradeBps: 500,
          isActive: true,
        })
        .onConflictDoNothing({ target: vaultsTable.slug });
      existing = await tx
        .select()
        .from(vaultsTable)
        .orderBy(asc(vaultsTable.id));
    }

    const primary =
      existing.find((vault) => vault.slug === "vault-1") ??
      existing.find((vault) => vault.isActive) ??
      existing[0];
    if (!primary) throw new Error("Could not create the Solana vault");

    const totals = existing.reduce(
      (sum, vault) => ({
        balanceLamports: sum.balanceLamports + vault.balanceLamports,
        allocatedLamports: sum.allocatedLamports + vault.allocatedLamports,
        totalDepositedLamports:
          sum.totalDepositedLamports + vault.totalDepositedLamports,
        realizedPnlLamports:
          sum.realizedPnlLamports + vault.realizedPnlLamports,
        totalCallerPayoutsLamports:
          sum.totalCallerPayoutsLamports + vault.totalCallerPayoutsLamports,
      }),
      {
        balanceLamports: 0,
        allocatedLamports: 0,
        totalDepositedLamports: 0,
        realizedPnlLamports: 0,
        totalCallerPayoutsLamports: 0,
      },
    );

    await tx
      .update(vaultsTable)
      .set({
        name: "Solana Vault",
        strategy: "Unified Solana vault (5% per certified call)",
        isActive: true,
        ...totals,
      })
      .where(eq(vaultsTable.id, primary.id));

    await tx
      .update(vaultPositionsTable)
      .set({ vaultId: primary.id })
      .where(sql`${vaultPositionsTable.vaultId} <> ${primary.id}`);
    await tx
      .update(callerPayoutsTable)
      .set({ vaultId: primary.id })
      .where(sql`${callerPayoutsTable.vaultId} <> ${primary.id}`);

    const archivedIds = existing
      .filter((vault) => vault.id !== primary.id)
      .map((vault) => vault.id);
    if (archivedIds.length > 0) {
      await tx
        .update(vaultsTable)
        .set({
          isActive: false,
          balanceLamports: 0,
          allocatedLamports: 0,
          totalDepositedLamports: 0,
          realizedPnlLamports: 0,
          totalCallerPayoutsLamports: 0,
        })
        .where(inArray(vaultsTable.id, archivedIds));
    }

    await tx
      .update(treasuryConfigTable)
      .set({ undistributedRemainderLamports: 0, updatedAt: new Date() });

    return tx
      .select()
      .from(vaultsTable)
      .where(eq(vaultsTable.id, primary.id));
  });
}

export async function recordFeeSplit(params: {
  sourceLabel: string;
  amountSol?: number;
  amountLamports?: number;
  sourceTxSignature?: string;
}) {
  const config = await getOrCreateTreasuryConfig();
  const vaults = await ensureSingleVault();
  if (vaults.length !== 1) {
    throw new Error(`Expected one active vault, found ${vaults.length}`);
  }

  const grossAmountLamports =
    params.amountLamports !== undefined
      ? params.amountLamports
      : Math.round((params.amountSol ?? 0) * LAMPORTS_PER_SOL);

  const split = computeSingleVaultFeeSplit(grossAmountLamports);

  const allocations: VaultAllocationEntry[] = vaults.map((v) => ({
    vaultId: v.id,
    vaultSlug: v.slug,
    vaultName: v.name,
    walletAddress: v.walletAddress,
    amountLamports: split.perVaultLamports,
  }));

  for (const v of vaults) {
    await db
      .update(vaultsTable)
      .set({
        balanceLamports: v.balanceLamports + split.perVaultLamports,
        totalDepositedLamports:
          v.totalDepositedLamports + split.perVaultLamports,
      })
      .where(eq(vaultsTable.id, v.id));
  }

  await db
    .update(treasuryConfigTable)
    .set({
      undistributedRemainderLamports: split.carryOutRemainderLamports,
      updatedAt: new Date(),
    })
    .where(eq(treasuryConfigTable.id, config.id));

  const [feeSplitRow] = await db
    .insert(feeSplitsTable)
    .values({
      sourceLabel: params.sourceLabel,
      sourceTxSignature: params.sourceTxSignature ?? null,
      grossAmountLamports: split.grossAmountLamports,
      carryInRemainderLamports: 0,
      perVaultLamports: split.perVaultLamports,
      carryOutRemainderLamports: split.carryOutRemainderLamports,
      vaultAllocations: allocations,
    })
    .returning();

  return { feeSplit: feeSplitRow!, split, allocations };
}

export async function executeVaultBuysForCertifiedCall(callId: number): Promise<{
  executed: boolean;
  reason?: string;
  positions: VaultPosition[];
}> {
  const [call] = await db
    .select()
    .from(callsTable)
    .where(eq(callsTable.id, callId));
  if (!call) throw new Error(`Call ${callId} not found`);

  const [caller] = await db
    .select()
    .from(callersTable)
    .where(eq(callersTable.id, call.callerId));
  if (!caller) throw new Error(`Caller ${call.callerId} not found`);

  const groupCaller = await getOrCreateCallerGroupProfile(caller, call.guildId);
  if (groupCaller.certificationStatus !== "certified") {
    return {
      executed: false,
      reason: `Caller @${caller.username} is '${groupCaller.certificationStatus}' in group ${call.guildId}, not 'certified'. Vaults only buy certified callers' calls.`,
      positions: [],
    };
  }

  const config = await getOrCreateTreasuryConfig();
  const vaults = await ensureSingleVault();
  const createdPositions: VaultPosition[] = [];

  for (const vault of vaults) {
    if (!vault.isActive || vault.balanceLamports <= config.simulatedNetworkFeeLamports) {
      continue;
    }

    try {
      const entry = computeSimulatedEntry({
        availableBalanceLamports: vault.balanceLamports,
        allocationPerTradeBps: vault.allocationPerTradeBps,
        entryPriceUsd: call.entryPriceUsd,
        solPriceUsd: config.solPriceUsd,
        slippageBps: config.simulatedSlippageBps,
        dexFeeBps: config.simulatedDexFeeBps,
        networkFeeLamports: config.simulatedNetworkFeeLamports,
      });

      const [pos] = await db
        .insert(vaultPositionsTable)
        .values({
          vaultId: vault.id,
          callId: call.id,
          callerId: caller.id,
          mint: call.mint,
          symbol: call.symbol,
          status: "open",
          entryPriceUsd: call.entryPriceUsd,
          currentPriceUsd: call.currentPriceUsd,
          costBasisLamports: entry.costBasisLamports,
          entryFeeLamports: entry.entryFeeLamports,
          tokensAcquired: entry.tokensAcquired,
        })
        .returning();

      await db
        .update(vaultsTable)
        .set({
          balanceLamports: vault.balanceLamports - entry.totalDebitLamports,
          allocatedLamports: vault.allocatedLamports + entry.totalDebitLamports,
        })
        .where(eq(vaultsTable.id, vault.id));

      createdPositions.push(pos!);
    } catch {
      // Skip vault if balance too small
    }
  }

  if (createdPositions.length > 0) {
    await db
      .update(callsTable)
      .set({ triggeredVaultBuy: true, lastUpdatedAt: new Date() })
      .where(eq(callsTable.id, call.id));
  }

  return {
    executed: createdPositions.length > 0,
    positions: createdPositions,
  };
}

export async function closeVaultPosition(
  positionId: number,
  exitPriceUsdOverride?: number,
) {
  const [position] = await db
    .select()
    .from(vaultPositionsTable)
    .where(eq(vaultPositionsTable.id, positionId));
  if (!position) throw new Error(`Position ${positionId} not found`);
  if (position.status === "closed") {
    throw new Error(`Position ${positionId} is already closed`);
  }

  const [vault] = await db
    .select()
    .from(vaultsTable)
    .where(eq(vaultsTable.id, position.vaultId));
  if (!vault) throw new Error(`Vault ${position.vaultId} not found`);

  const [caller] = await db
    .select()
    .from(callersTable)
    .where(eq(callersTable.id, position.callerId));
  const [call] = await db
    .select({ guildId: callsTable.guildId })
    .from(callsTable)
    .where(eq(callsTable.id, position.callId))
    .limit(1);
  const effectiveGuildId = call?.guildId ?? caller?.guildId ?? "default-guild";
  const groupCaller = caller
    ? await getOrCreateCallerGroupProfile(caller, effectiveGuildId)
    : null;

  const config = await getOrCreateTreasuryConfig();
  const exitPriceUsd =
    exitPriceUsdOverride !== undefined
      ? exitPriceUsdOverride
      : position.currentPriceUsd;

  const settlement = computeSimulatedCloseAndPayout({
    costBasisLamports: position.costBasisLamports,
    entryFeeLamports: position.entryFeeLamports,
    tokensAcquired: position.tokensAcquired,
    exitPriceUsd,
    solPriceUsd: config.solPriceUsd,
    slippageBps: config.simulatedSlippageBps,
    dexFeeBps: config.simulatedDexFeeBps,
    networkFeeLamports: config.simulatedNetworkFeeLamports,
    callerProfitShareBps: config.callerProfitShareBps,
  });

  const [closedPosition] = await db
    .update(vaultPositionsTable)
    .set({
      status: "closed",
      currentPriceUsd: exitPriceUsd,
      exitPriceUsd,
      exitFeeLamports: settlement.exitFeeLamports,
      grossProceedsLamports: settlement.grossProceedsLamports,
      realizedNetProfitLamports: settlement.realizedNetProfitLamports,
      callerPayoutLamports: settlement.callerPayoutLamports,
      vaultRetainedLamports: settlement.vaultRetainedProfitLamports,
      closedAt: new Date(),
    })
    .where(eq(vaultPositionsTable.id, position.id))
    .returning();

  const totalCostLamports =
    position.costBasisLamports + position.entryFeeLamports;

  await db
    .update(vaultsTable)
    .set({
      balanceLamports: vault.balanceLamports + settlement.vaultCreditLamports,
      allocatedLamports: Math.max(
        0,
        vault.allocatedLamports - totalCostLamports,
      ),
      realizedPnlLamports:
        vault.realizedPnlLamports + settlement.vaultRetainedProfitLamports,
      totalCallerPayoutsLamports:
        vault.totalCallerPayoutsLamports + settlement.callerPayoutLamports,
    })
    .where(eq(vaultsTable.id, vault.id));

  let payoutRecord = null;
  if (settlement.callerPayoutLamports > 0) {
    const [insertedPayout] = await db
      .insert(callerPayoutsTable)
      .values({
        callerId: position.callerId,
        guildId: effectiveGuildId,
        vaultId: position.vaultId,
        positionId: position.id,
        realizedNetProfitLamports: settlement.realizedNetProfitLamports,
        payoutLamports: settlement.callerPayoutLamports,
        shareBps: config.callerProfitShareBps,
        status: "simulated_settled",
        payoutWallet: groupCaller?.payoutWallet ?? caller?.payoutWallet ?? null,
      })
      .returning();
    payoutRecord = insertedPayout!;
  }

  return {
    position: closedPosition!,
    settlement,
    payoutRecord,
  };
}

let seededPromise: Promise<void> | null = null;

export async function ensureSeededTreasuryAndDemoData(): Promise<void> {
  if (seededPromise) return seededPromise;
  seededPromise = (async () => {
    await getOrCreateTreasuryConfig();
    await ensureSingleVault();

    const existingCallers = await db.select().from(callersTable).limit(1);
    if (existingCallers.length > 0) return;

    // Seed initial Pump.fun creator fees into the single vault.
    await recordFeeSplit({
      sourceLabel: "Pump.fun Creator Fee Batch #1 (Simulated)",
      amountSol: 45,
      sourceTxSignature: "sim_pump_fee_batch_001",
    });
    await recordFeeSplit({
      sourceLabel: "Pump.fun Creator Fee Batch #2 (Simulated)",
      amountSol: 30,
      sourceTxSignature: "sim_pump_fee_batch_002",
    });

    // Seed 4 callers representing all certification lifecycle states
    const [alphaCaller] = await db
      .insert(callersTable)
      .values({
        discordUserId: "100100100100100101",
        username: "sol_sniper",
        displayName: "SolSniper",
        payoutWallet: "Ca11erSo1SniperPayoutWa11et1111111111111111",
        certificationStatus: "certified",
        certifiedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
        certifiedBy: "admin",
        certificationNotes: "Passed 10-call / 60% net-positive hit-rate gate",
      })
      .returning();

    const [eligibleCaller] = await db
      .insert(callersTable)
      .values({
        discordUserId: "100100100100100102",
        username: "pump_hunter",
        displayName: "PumpHunter",
        payoutWallet: "Ca11erPumpHunterPayoutWa11et222222222222222",
        certificationStatus: "eligible",
        certificationNotes: "Meets automated gate; awaiting manual admin approval",
      })
      .returning();

    const [risingCaller] = await db
      .insert(callersTable)
      .values({
        discordUserId: "100100100100100103",
        username: "degen_scout",
        displayName: "DegenScout",
        payoutWallet: "Ca11erDegenScoutPayoutWa11et333333333333333",
        certificationStatus: "unqualified",
      })
      .returning();

    const [strugglingCaller] = await db
      .insert(callersTable)
      .values({
        discordUserId: "100100100100100104",
        username: "ape_anon",
        displayName: "ApeAnon",
        payoutWallet: "Ca11erApeAnonPayoutWa11et444444444444444444",
        certificationStatus: "unqualified",
      })
      .returning();

    const sampleTokens = [
      { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", price: 0.000024, mc: 1850000000 },
      { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "WIF", name: "dogwifhat", price: 1.82, mc: 1820000000 },
      { mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", symbol: "POPCAT", name: "Popcat", price: 0.94, mc: 920000000 },
      { mint: "ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82", symbol: "BOME", name: "BOOK OF MEME", price: 0.0082, mc: 565000000 },
      { mint: "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5", symbol: "MEW", name: "cat in a dogs world", price: 0.0061, mc: 540000000 },
    ];

    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    // 34 all-time calls for SolSniper (73.5% hit rate, strong positive return)
    const sniperCalls = [];
    for (let i = 0; i < 34; i++) {
      const tok = sampleTokens[i % sampleTokens.length]!;
      const isWin = i % 4 !== 0; // 25/34 wins = 73.5%
      const mult = isWin ? Number((1.35 + (i % 5) * 0.42).toFixed(2)) : Number((0.68 + (i % 3) * 0.08).toFixed(2));
      const athMult = isWin ? Number((mult + 0.65).toFixed(2)) : Number((1.12).toFixed(2));
      const netReturnPct = Number(((mult - 1) * 100).toFixed(2));
      sniperCalls.push({
        callerId: alphaCaller!.id,
        mint: tok.mint,
        symbol: tok.symbol,
        name: tok.name,
        channelId: "#alpha-calls",
        entryPriceUsd: Number((tok.price / mult).toFixed(8)),
        entryMarketCapUsd: Math.round(tok.mc / mult),
        currentPriceUsd: tok.price,
        currentMarketCapUsd: tok.mc,
        athPriceUsd: Number(((tok.price / mult) * athMult).toFixed(8)),
        athMarketCapUsd: Math.round((tok.mc / mult) * athMult),
        currentMultiplier: mult,
        athMultiplier: athMult,
        netReturnPct,
        isFirstCall: true,
        triggeredVaultBuy: i < 2,
        calledAt: new Date(nowMs - (2 + (i % 25)) * dayMs),
      });
    }
    const insertedSniperCalls = await db
      .insert(callsTable)
      .values(sniperCalls)
      .returning();

    // 31 all-time calls for PumpHunter (64.5% hit rate -> eligible for manual review!)
    const hunterCalls = [];
    for (let i = 0; i < 31; i++) {
      const tok = sampleTokens[(i + 1) % sampleTokens.length]!;
      const isWin = i < 20; // 20/31 = 64.52%
      const mult = isWin ? Number((1.28 + (i % 4) * 0.35).toFixed(2)) : Number((0.76 + (i % 3) * 0.06).toFixed(2));
      const athMult = isWin ? Number((mult + 0.45).toFixed(2)) : 1.08;
      hunterCalls.push({
        callerId: eligibleCaller!.id,
        mint: tok.mint,
        symbol: tok.symbol,
        name: tok.name,
        channelId: "#alpha-calls",
        entryPriceUsd: Number((tok.price / mult).toFixed(8)),
        entryMarketCapUsd: Math.round(tok.mc / mult),
        currentPriceUsd: tok.price,
        currentMarketCapUsd: tok.mc,
        athPriceUsd: Number(((tok.price / mult) * athMult).toFixed(8)),
        athMarketCapUsd: Math.round((tok.mc / mult) * athMult),
        currentMultiplier: mult,
        athMultiplier: athMult,
        netReturnPct: Number(((mult - 1) * 100).toFixed(2)),
        isFirstCall: true,
        triggeredVaultBuy: false,
        calledAt: new Date(nowMs - (2 + (i % 24)) * dayMs),
      });
    }
    await db.insert(callsTable).values(hunterCalls);

    // 8 calls for DegenScout, below the 10-call minimum
    const scoutCalls = [];
    for (let i = 0; i < 8; i++) {
      const tok = sampleTokens[(i + 2) % sampleTokens.length]!;
      const isWin = i < 5;
      const mult = isWin ? 1.55 : 0.78;
      scoutCalls.push({
        callerId: risingCaller!.id,
        mint: tok.mint,
        symbol: tok.symbol,
        name: tok.name,
        channelId: "#gem-hunters",
        entryPriceUsd: Number((tok.price / mult).toFixed(8)),
        entryMarketCapUsd: Math.round(tok.mc / mult),
        currentPriceUsd: tok.price,
        currentMarketCapUsd: tok.mc,
        athPriceUsd: Number(((tok.price / mult) * (mult + 0.4)).toFixed(8)),
        athMarketCapUsd: Math.round((tok.mc / mult) * (mult + 0.4)),
        currentMultiplier: mult,
        athMultiplier: Number((mult + 0.4).toFixed(2)),
        netReturnPct: Number(((mult - 1) * 100).toFixed(2)),
        isFirstCall: true,
        triggeredVaultBuy: false,
        calledAt: new Date(nowMs - (2 + i) * dayMs),
      });
    }
    await db.insert(callsTable).values(scoutCalls);

    // 32 calls for ApeAnon (only 40.6% hit rate -> unqualified)
    const apeCalls = [];
    for (let i = 0; i < 32; i++) {
      const tok = sampleTokens[(i + 3) % sampleTokens.length]!;
      const isWin = i < 13;
      const mult = isWin ? 1.25 : 0.65;
      apeCalls.push({
        callerId: strugglingCaller!.id,
        mint: tok.mint,
        symbol: tok.symbol,
        name: tok.name,
        channelId: "#degen-chat",
        entryPriceUsd: Number((tok.price / mult).toFixed(8)),
        entryMarketCapUsd: Math.round(tok.mc / mult),
        currentPriceUsd: tok.price,
        currentMarketCapUsd: tok.mc,
        athPriceUsd: Number(((tok.price / mult) * 1.3).toFixed(8)),
        athMarketCapUsd: Math.round((tok.mc / mult) * 1.3),
        currentMultiplier: mult,
        athMultiplier: 1.3,
        netReturnPct: Number(((mult - 1) * 100).toFixed(2)),
        isFirstCall: true,
        triggeredVaultBuy: false,
        calledAt: new Date(nowMs - (2 + (i % 25)) * dayMs),
      });
    }
    await db.insert(callsTable).values(apeCalls);

    await db.insert(certificationAuditLogTable).values({
      callerId: alphaCaller!.id,
      previousStatus: "eligible",
      newStatus: "certified",
      actor: "admin",
      reason: "Initial certified caller — verified 34 calls aged >=24h, 73.5% hit rate",
      metricsSnapshot: { totalCallsCount: 34, hitRatePct: 73.53 },
    });

    // Execute single-vault buys on 2 certified calls: close one at profit and keep one open.
    if (insertedSniperCalls[1]) {
      const buy1 = await executeVaultBuysForCertifiedCall(insertedSniperCalls[1].id);
      for (const pos of buy1.positions) {
        await closeVaultPosition(pos.id, Number((pos.entryPriceUsd * 2.15).toFixed(8)));
      }
    }
    if (insertedSniperCalls[2]) {
      await executeVaultBuysForCertifiedCall(insertedSniperCalls[2].id);
    }
  })();

  return seededPromise;
}

export async function getTreasuryOverview() {
  const vaults = await ensureSingleVault();
  const config = await getOrCreateTreasuryConfig();
  const splits = await db
    .select()
    .from(feeSplitsTable)
    .orderBy(desc(feeSplitsTable.createdAt))
    .limit(25);
  const payouts = await db
    .select()
    .from(callerPayoutsTable)
    .orderBy(desc(callerPayoutsTable.createdAt))
    .limit(50);

  const totalVaultBalanceLamports = vaults.reduce(
    (acc, v) => acc + v.balanceLamports,
    0,
  );
  const totalAllocatedLamports = vaults.reduce(
    (acc, v) => acc + v.allocatedLamports,
    0,
  );
  const totalDepositedLamports = vaults.reduce(
    (acc, v) => acc + v.totalDepositedLamports,
    0,
  );
  const totalRealizedPnlLamports = vaults.reduce(
    (acc, v) => acc + v.realizedPnlLamports,
    0,
  );
  const totalCallerPayoutsLamports = vaults.reduce(
    (acc, v) => acc + v.totalCallerPayoutsLamports,
    0,
  );

  return {
    config,
    vaults,
    splits,
    payouts,
    totals: {
      totalVaultBalanceLamports,
      totalVaultBalanceSol: lamportsToSol(totalVaultBalanceLamports),
      totalAllocatedLamports,
      totalAllocatedSol: lamportsToSol(totalAllocatedLamports),
      totalDepositedLamports,
      totalDepositedSol: lamportsToSol(totalDepositedLamports),
      totalRealizedPnlLamports,
      totalRealizedPnlSol: lamportsToSol(totalRealizedPnlLamports),
      totalCallerPayoutsLamports,
      totalCallerPayoutsSol: lamportsToSol(totalCallerPayoutsLamports),
      undistributedRemainderLamports: config.undistributedRemainderLamports,
    },
  };
}
