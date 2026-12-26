import {
  pgTable,
  serial,
  text,
  integer,
  doublePrecision,
  boolean,
  timestamp,
  bigint,
  jsonb,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
export * from "./cardShareLinks";
export * from "./scanDisplay";

export const callersTable = pgTable("callers", {
  id: serial("id").primaryKey(),
  discordUserId: text("discord_user_id").notNull().unique(),
  username: text("username").notNull(),
  displayName: text("display_name").notNull(),
  avatarUrl: text("avatar_url"),
  guildId: text("guild_id").notNull().default("default-guild"),
  payoutWallet: text("payout_wallet"),
  /**
   * Set when this row is an alias of another caller (same person on another
   * platform, matched by payout wallet). Alias rows keep their own platform
   * id so sign-in/commands still find them, but every row they own belongs to
   * the account caller.
   */
  accountId: integer("account_id"),
  certificationStatus: text("certification_status")
    .notNull()
    .default("unqualified"), // unqualified | eligible | certified | revoked
  certifiedAt: timestamp("certified_at"),
  certifiedBy: text("certified_by"),
  certificationNotes: text("certification_notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const callerGroupProfilesTable = pgTable(
  "caller_group_profiles",
  {
    id: serial("id").primaryKey(),
    callerId: integer("caller_id")
      .notNull()
      .references(() => callersTable.id, { onDelete: "cascade" }),
    guildId: text("guild_id").notNull(),
    payoutWallet: text("payout_wallet"),
    certificationStatus: text("certification_status")
      .notNull()
      .default("unqualified"),
    certifiedAt: timestamp("certified_at"),
    certifiedBy: text("certified_by"),
    certificationNotes: text("certification_notes"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    callerGuildUnique: uniqueIndex("caller_group_profiles_caller_guild_unique").on(
      table.callerId,
      table.guildId,
    ),
    guildCallerIndex: index("caller_group_profiles_guild_caller_idx").on(
      table.guildId,
      table.callerId,
    ),
  }),
);

export const tokenScansTable = pgTable(
  "token_scans",
  {
  id: serial("id").primaryKey(),
  mint: text("mint").notNull(),
  symbol: text("symbol").notNull(),
  name: text("name").notNull(),
  pairAddress: text("pair_address"),
  dexId: text("dex_id"),
  priceUsd: doublePrecision("price_usd").notNull(),
  marketCapUsd: doublePrecision("market_cap_usd").notNull(),
  fdvUsd: doublePrecision("fdv_usd"),
  liquidityUsd: doublePrecision("liquidity_usd").notNull(),
  volume5mUsd: doublePrecision("volume_5m_usd").notNull().default(0),
  volume1hUsd: doublePrecision("volume_1h_usd").notNull().default(0),
  volume6hUsd: doublePrecision("volume_6h_usd").notNull().default(0),
  volume24hUsd: doublePrecision("volume_24h_usd").notNull().default(0),
  priceChange5m: doublePrecision("price_change_5m").notNull().default(0),
  priceChange1h: doublePrecision("price_change_1h").notNull().default(0),
  priceChange6h: doublePrecision("price_change_6h").notNull().default(0),
  priceChange24h: doublePrecision("price_change_24h").notNull().default(0),
  buys24h: integer("buys_24h").notNull().default(0),
  sells24h: integer("sells_24h").notNull().default(0),
  top10HolderPct: doublePrecision("top10_holder_pct"),
  riskScore: integer("risk_score"),
  riskLevel: text("risk_level").notNull().default("medium"),
  riskFlags: jsonb("risk_flags").$type<string[]>().notNull().default([]),
  mintAuthorityRevoked: boolean("mint_authority_revoked"),
  freezeAuthorityRevoked: boolean("freeze_authority_revoked"),
  lpBurnedPct: doublePrecision("lp_burned_pct"),
  isPumpFun: boolean("is_pump_fun").notNull().default(false),
  pairCreatedAt: timestamp("pair_created_at"),
  rawSnapshot: jsonb("raw_snapshot").$type<Record<string, unknown>>(),
  guildId: text("guild_id"),
  scannedByDiscordId: text("scanned_by_discord_id"),
  channelId: text("channel_id"),
  scannedAt: timestamp("scanned_at").notNull().defaultNow(),
  },
  (table) => ({
    guildMintScannedAtIndex: index("token_scans_guild_mint_scanned_at_idx").on(
      table.guildId,
      table.mint,
      table.scannedAt,
    ),
    guildScannerScannedAtIndex: index("token_scans_guild_scanner_scanned_at_idx").on(
      table.guildId,
      table.scannedByDiscordId,
      table.scannedAt,
    ),
  }),
);

export const callsTable = pgTable(
  "calls",
  {
  id: serial("id").primaryKey(),
  callerId: integer("caller_id")
    .notNull()
    .references(() => callersTable.id, { onDelete: "cascade" }),
  mint: text("mint").notNull(),
  symbol: text("symbol").notNull(),
  name: text("name").notNull(),
  guildId: text("guild_id").notNull().default("default-guild"),
  channelId: text("channel_id").notNull().default("#alpha-calls"),
  messageId: text("message_id"),
  entryPriceUsd: doublePrecision("entry_price_usd").notNull(),
  entryMarketCapUsd: doublePrecision("entry_market_cap_usd").notNull(),
  currentPriceUsd: doublePrecision("current_price_usd").notNull(),
  currentMarketCapUsd: doublePrecision("current_market_cap_usd").notNull(),
  athPriceUsd: doublePrecision("ath_price_usd").notNull(),
  athMarketCapUsd: doublePrecision("ath_market_cap_usd").notNull(),
  currentMultiplier: doublePrecision("current_multiplier").notNull().default(1),
  athMultiplier: doublePrecision("ath_multiplier").notNull().default(1),
  netReturnPct: doublePrecision("net_return_pct").notNull().default(0),
  isFirstCall: boolean("is_first_call").notNull().default(true),
  triggeredVaultBuy: boolean("triggered_vault_buy").notNull().default(false),
  calledAt: timestamp("called_at").notNull().defaultNow(),
  lastUpdatedAt: timestamp("last_updated_at").notNull().defaultNow(),
  },
  (table) => ({
    guildCallerCalledAtIndex: index("calls_guild_caller_called_at_idx").on(
      table.guildId,
      table.callerId,
      table.calledAt,
    ),
    guildMintCalledAtIndex: index("calls_guild_mint_called_at_idx").on(
      table.guildId,
      table.mint,
      table.calledAt,
    ),
  }),
);

export const callThesesTable = pgTable(
  "call_theses",
  {
    id: serial("id").primaryKey(),
    callId: integer("call_id")
      .references(() => callsTable.id, { onDelete: "cascade" }),
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
    parentMessageId: text("parent_message_id").notNull(),
    mint: text("mint").notNull(),
    symbol: text("symbol").notNull(),
    name: text("name").notNull(),
    submitterDiscordId: text("submitter_discord_id").notNull(),
    submitterUsername: text("submitter_username").notNull(),
    submitterDisplayName: text("submitter_display_name").notNull(),
    thesis: text("thesis").notNull(),
    publicMessageId: text("public_message_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    parentMessageSubmitterUnique: uniqueIndex(
      "call_theses_message_submitter_unique",
    ).on(
      table.guildId,
      table.parentMessageId,
      table.submitterDiscordId,
    ),
  }),
);

export const vaultsTable = pgTable("vaults", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  walletAddress: text("wallet_address").notNull().unique(),
  strategy: text("strategy").notNull(),
  balanceLamports: bigint("balance_lamports", { mode: "number" })
    .notNull()
    .default(0),
  allocatedLamports: bigint("allocated_lamports", { mode: "number" })
    .notNull()
    .default(0),
  totalDepositedLamports: bigint("total_deposited_lamports", { mode: "number" })
    .notNull()
    .default(0),
  realizedPnlLamports: bigint("realized_pnl_lamports", { mode: "number" })
    .notNull()
    .default(0),
  totalCallerPayoutsLamports: bigint("total_caller_payouts_lamports", {
    mode: "number",
  })
    .notNull()
    .default(0),
  allocationPerTradeBps: integer("allocation_per_trade_bps")
    .notNull()
    .default(500),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const treasuryConfigTable = pgTable("treasury_config", {
  id: serial("id").primaryKey(),
  feeCollectorWallet: text("fee_collector_wallet").notNull(),
  fundingTokenMint: text("funding_token_mint"),
  fundingPlatform: text("funding_platform").notNull().default("pump.fun"),
  callerProfitShareBps: integer("caller_profit_share_bps")
    .notNull()
    .default(2500),
  simulatedSlippageBps: integer("simulated_slippage_bps").notNull().default(75),
  simulatedDexFeeBps: integer("simulated_dex_fee_bps").notNull().default(25),
  simulatedNetworkFeeLamports: bigint("simulated_network_fee_lamports", {
    mode: "number",
  })
    .notNull()
    .default(150000),
  solPriceUsd: doublePrecision("sol_price_usd").notNull().default(180),
  undistributedRemainderLamports: bigint("undistributed_remainder_lamports", {
    mode: "number",
  })
    .notNull()
    .default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export interface VaultAllocationEntry {
  vaultId: number;
  vaultSlug: string;
  vaultName: string;
  walletAddress: string;
  amountLamports: number;
}

export const feeSplitsTable = pgTable("fee_splits", {
  id: serial("id").primaryKey(),
  sourceLabel: text("source_label").notNull(),
  sourceTxSignature: text("source_tx_signature"),
  grossAmountLamports: bigint("gross_amount_lamports", {
    mode: "number",
  }).notNull(),
  carryInRemainderLamports: bigint("carry_in_remainder_lamports", {
    mode: "number",
  })
    .notNull()
    .default(0),
  perVaultLamports: bigint("per_vault_lamports", { mode: "number" }).notNull(),
  carryOutRemainderLamports: bigint("carry_out_remainder_lamports", {
    mode: "number",
  })
    .notNull()
    .default(0),
  vaultAllocations: jsonb("vault_allocations")
    .$type<VaultAllocationEntry[]>()
    .notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const vaultPositionsTable = pgTable("vault_positions", {
  id: serial("id").primaryKey(),
  vaultId: integer("vault_id")
    .notNull()
    .references(() => vaultsTable.id, { onDelete: "cascade" }),
  callId: integer("call_id")
    .notNull()
    .references(() => callsTable.id, { onDelete: "cascade" }),
  callerId: integer("caller_id")
    .notNull()
    .references(() => callersTable.id, { onDelete: "cascade" }),
  mint: text("mint").notNull(),
  symbol: text("symbol").notNull(),
  status: text("status").notNull().default("open"), // open | closed
  entryPriceUsd: doublePrecision("entry_price_usd").notNull(),
  currentPriceUsd: doublePrecision("current_price_usd").notNull(),
  exitPriceUsd: doublePrecision("exit_price_usd"),
  costBasisLamports: bigint("cost_basis_lamports", {
    mode: "number",
  }).notNull(),
  entryFeeLamports: bigint("entry_fee_lamports", { mode: "number" }).notNull(),
  exitFeeLamports: bigint("exit_fee_lamports", { mode: "number" })
    .notNull()
    .default(0),
  tokensAcquired: doublePrecision("tokens_acquired").notNull(),
  grossProceedsLamports: bigint("gross_proceeds_lamports", { mode: "number" }),
  realizedNetProfitLamports: bigint("realized_net_profit_lamports", {
    mode: "number",
  }),
  callerPayoutLamports: bigint("caller_payout_lamports", { mode: "number" })
    .notNull()
    .default(0),
  vaultRetainedLamports: bigint("vault_retained_lamports", { mode: "number" })
    .notNull()
    .default(0),
  openedAt: timestamp("opened_at").notNull().defaultNow(),
  closedAt: timestamp("closed_at"),
});

export const callerPayoutsTable = pgTable(
  "caller_payouts",
  {
    id: serial("id").primaryKey(),
    callerId: integer("caller_id")
      .notNull()
      .references(() => callersTable.id, { onDelete: "cascade" }),
    guildId: text("guild_id"),
    vaultId: integer("vault_id")
      .notNull()
      .references(() => vaultsTable.id, { onDelete: "cascade" }),
    positionId: integer("position_id")
      .notNull()
      .references(() => vaultPositionsTable.id, { onDelete: "cascade" }),
    realizedNetProfitLamports: bigint("realized_net_profit_lamports", {
      mode: "number",
    }).notNull(),
    payoutLamports: bigint("payout_lamports", { mode: "number" }).notNull(),
    shareBps: integer("share_bps").notNull().default(2500),
    status: text("status").notNull().default("simulated_settled"),
    payoutWallet: text("payout_wallet"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    guildCallerCreatedAtIndex: index("caller_payouts_guild_caller_created_at_idx").on(
      table.guildId,
      table.callerId,
      table.createdAt,
    ),
  }),
);

export const certificationAuditLogTable = pgTable("certification_audit_log", {
  id: serial("id").primaryKey(),
  callerId: integer("caller_id")
    .notNull()
    .references(() => callersTable.id, { onDelete: "cascade" }),
  guildId: text("guild_id"),
  previousStatus: text("previous_status").notNull(),
  newStatus: text("new_status").notNull(),
  actor: text("actor").notNull(),
  reason: text("reason"),
  metricsSnapshot: jsonb("metrics_snapshot").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const adminManualActionsTable = pgTable(
  "admin_manual_actions",
  {
    id: serial("id").primaryKey(),
    callId: integer("call_id")
      .notNull()
      .references(() => callsTable.id, { onDelete: "cascade" }),
    callerId: integer("caller_id")
      .notNull()
      .references(() => callersTable.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    mint: text("mint").notNull(),
    symbol: text("symbol").notNull(),
    name: text("name").notNull(),
    amountUsd: doublePrecision("amount_usd").notNull(),
    note: text("note"),
    actorWallet: text("actor_wallet").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    actionValid: check(
      "admin_manual_actions_action_check",
      sql`${table.action} in ('buy', 'sell', 'caller_reward')`,
    ),
    positiveAmount: check(
      "admin_manual_actions_amount_check",
      sql`${table.amountUsd} > 0 and ${table.amountUsd} <= 1000000000`,
    ),
    callerCreatedAtIndex: index("admin_manual_actions_caller_created_at_idx").on(
      table.callerId,
      table.createdAt,
    ),
    callCreatedAtIndex: index("admin_manual_actions_call_created_at_idx").on(
      table.callId,
      table.createdAt,
    ),
  }),
);

export const treasuryPaymentNotificationsTable = pgTable(
  "treasury_payment_notifications",
  {
    id: serial("id").primaryKey(),
    transactionSignature: text("transaction_signature").notNull(),
    callerId: integer("caller_id")
      .notNull()
      .references(() => callersTable.id, { onDelete: "cascade" }),
    guildId: text("guild_id").notNull(),
    payoutWallet: text("payout_wallet").notNull(),
    amountUsd: doublePrecision("amount_usd").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    sentAt: timestamp("sent_at"),
  },
  (table) => ({
    transactionCallerUnique: uniqueIndex(
      "treasury_payment_notifications_tx_caller_unique",
    ).on(table.transactionSignature, table.callerId),
    pendingIndex: index("treasury_payment_notifications_pending_idx").on(
      table.status,
      table.createdAt,
    ),
  }),
);

export const treasuryPaymentWatcherStateTable = pgTable(
  "treasury_payment_watcher_state",
  {
    id: text("id").primaryKey(),
    lastSignature: text("last_signature"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
);

export const adminAuthChallengesTable = pgTable("admin_auth_challenges", {
  nonce: text("nonce").primaryKey(),
  walletAddress: text("wallet_address").notNull(),
  message: text("message").notNull(),
  origin: text("origin").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const tradingWalletTradesTable = pgTable(
  "trading_wallet_trades",
  {
    id: serial("id").primaryKey(),
    walletAddress: text("wallet_address").notNull(),
    transactionSignature: text("transaction_signature").notNull(),
    slot: bigint("slot", { mode: "number" }),
    blockTime: timestamp("block_time").notNull(),
    side: text("side").notNull(), // buy | sell
    mint: text("mint").notNull(),
    tokenAmount: doublePrecision("token_amount").notNull(),
    quoteAsset: text("quote_asset").notNull(), // SOL | USDC | USDT
    quoteAmount: doublePrecision("quote_amount").notNull(),
    quoteUsd: doublePrecision("quote_usd"),
    effectivePriceUsd: doublePrecision("effective_price_usd"),
    feeLamports: bigint("fee_lamports", { mode: "number" })
      .notNull()
      .default(0),
    matchedCallId: integer("matched_call_id").references(() => callsTable.id, {
      onDelete: "set null",
    }),
    matchedScanId: integer("matched_scan_id").references(
      () => tokenScansTable.id,
      { onDelete: "set null" },
    ),
    entryLatencySec: doublePrecision("entry_latency_sec"),
    slippageVsCallPct: doublePrecision("slippage_vs_call_pct"),
    dexPrograms: jsonb("dex_programs").$type<string[]>().notNull().default([]),
    rawDeltas: jsonb("raw_deltas").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    sideValid: check(
      "trading_wallet_trades_side_check",
      sql`${table.side} in ('buy', 'sell')`,
    ),
    walletTxMintSideUnique: uniqueIndex(
      "trading_wallet_trades_wallet_tx_mint_side_unique",
    ).on(
      table.walletAddress,
      table.transactionSignature,
      table.mint,
      table.side,
    ),
    walletBlockTimeIndex: index(
      "trading_wallet_trades_wallet_block_time_idx",
    ).on(table.walletAddress, table.blockTime),
    mintBlockTimeIndex: index("trading_wallet_trades_mint_block_time_idx").on(
      table.mint,
      table.blockTime,
    ),
    matchedCallIndex: index("trading_wallet_trades_matched_call_idx").on(
      table.matchedCallId,
    ),
  }),
);

export const tradingWalletWatcherStateTable = pgTable(
  "trading_wallet_watcher_state",
  {
    walletAddress: text("wallet_address").primaryKey(),
    lastSignature: text("last_signature"),
    backfillCompleted: boolean("backfill_completed").notNull().default(false),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
);

export const tradingPositionQuotesTable = pgTable(
  "trading_position_quotes",
  {
    id: serial("id").primaryKey(),
    walletAddress: text("wallet_address").notNull(),
    mint: text("mint").notNull(),
    positionFirstBuyAt: timestamp("position_first_buy_at").notNull(),
    priceUsd: doublePrecision("price_usd").notNull(),
    liquidityUsd: doublePrecision("liquidity_usd").notNull(),
    pairAddress: text("pair_address"),
    capturedAt: timestamp("captured_at").notNull().defaultNow(),
  },
  (table) => ({
    positionCapturedIndex: index("trading_position_quotes_position_captured_idx").on(
      table.walletAddress, table.mint, table.positionFirstBuyAt, table.capturedAt,
    ),
  }),
);

export const tradingPositionAlertsTable = pgTable(
  "trading_position_alerts",
  {
    id: serial("id").primaryKey(),
    walletAddress: text("wallet_address").notNull(),
    mint: text("mint").notNull(),
    positionFirstBuyAt: timestamp("position_first_buy_at").notNull(),
    kind: text("kind").notNull(),
    multiple: doublePrecision("multiple").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    sentAt: timestamp("sent_at"),
  },
  (table) => ({
    positionKindUnique: uniqueIndex("trading_position_alerts_position_kind_unique").on(
      table.walletAddress, table.mint, table.positionFirstBuyAt, table.kind,
    ),
  }),
);

export const tradingDailyDigestsTable = pgTable("trading_daily_digests", {
  day: text("day").primaryKey(),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  sentAt: timestamp("sent_at"),
});

export const smartMoneySwapsTable = pgTable(
  "smart_money_swaps",
  {
    id: serial("id").primaryKey(),
    walletAddress: text("wallet_address").notNull(),
    transactionSignature: text("transaction_signature").notNull(),
    blockTime: timestamp("block_time").notNull(),
    side: text("side").notNull(),
    mint: text("mint").notNull(),
    tokenAmount: doublePrecision("token_amount").notNull(),
    quoteAsset: text("quote_asset").notNull(),
    quoteAmount: doublePrecision("quote_amount").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    walletSignatureMintSideUnique: uniqueIndex("smart_money_swaps_unique").on(
      table.walletAddress, table.transactionSignature, table.mint, table.side,
    ),
    mintTimeIndex: index("smart_money_swaps_mint_time_idx").on(table.mint, table.blockTime),
  }),
);

export const smartMoneyWatcherStateTable = pgTable("smart_money_watcher_state", {
  walletAddress: text("wallet_address").primaryKey(),
  lastSignature: text("last_signature"),
  backfillCompleted: boolean("backfill_completed").notNull().default(false),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const privateTraderSignalOutboxTable = pgTable("private_trader_signal_outbox", {
  callId: integer("call_id").primaryKey().references(() => callsTable.id, { onDelete: "cascade" }),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at").notNull().defaultNow(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  sentAt: timestamp("sent_at"),
});

export const callOutcomeSnapshotsTable = pgTable(
  "call_outcome_snapshots",
  {
    id: serial("id").primaryKey(),
    callId: integer("call_id")
      .notNull()
      .references(() => callsTable.id, { onDelete: "cascade" }),
    mint: text("mint").notNull(),
    horizon: text("horizon").notNull(), // 5m | 15m | 1h | 4h | 24h
    targetAt: timestamp("target_at").notNull(),
    capturedAt: timestamp("captured_at").notNull().defaultNow(),
    captureLagSec: doublePrecision("capture_lag_sec").notNull(),
    priceUsd: doublePrecision("price_usd"),
    marketCapUsd: doublePrecision("market_cap_usd"),
    liquidityUsd: doublePrecision("liquidity_usd"),
    volume5mUsd: doublePrecision("volume_5m_usd"),
    volume1hUsd: doublePrecision("volume_1h_usd"),
    returnMultiple: doublePrecision("return_multiple"),
    returnPct: doublePrecision("return_pct"),
    athMultipleSoFar: doublePrecision("ath_multiple_so_far"),
    pairDead: boolean("pair_dead").notNull().default(false),
  },
  (table) => ({
    horizonValid: check(
      "call_outcome_snapshots_horizon_check",
      sql`${table.horizon} in ('5m', '15m', '1h', '4h', '24h')`,
    ),
    callHorizonUnique: uniqueIndex(
      "call_outcome_snapshots_call_horizon_unique",
    ).on(table.callId, table.horizon),
    horizonCapturedIndex: index(
      "call_outcome_snapshots_horizon_captured_idx",
    ).on(table.horizon, table.capturedAt),
  }),
);

export const callPeakObservationsTable = pgTable(
  "call_peak_observations",
  {
    id: serial("id").primaryKey(),
    callId: integer("call_id").notNull().references(() => callsTable.id, { onDelete: "cascade" }),
    observedAt: timestamp("observed_at").notNull(),
    priceUsd: doublePrecision("price_usd").notNull(),
    marketCapUsd: doublePrecision("market_cap_usd").notNull(),
    athMultiplier: doublePrecision("ath_multiplier").notNull(),
  },
  (table) => ({
    callObservedIndex: index("call_peak_observations_call_observed_idx").on(table.callId, table.observedAt),
  }),
);

export type Caller = typeof callersTable.$inferSelect;
export type CallerGroupProfile = typeof callerGroupProfilesTable.$inferSelect;
export type TokenScan = typeof tokenScansTable.$inferSelect;
export type Call = typeof callsTable.$inferSelect;
export type CallThesis = typeof callThesesTable.$inferSelect;
export type Vault = typeof vaultsTable.$inferSelect;
export type TreasuryConfig = typeof treasuryConfigTable.$inferSelect;
export type FeeSplit = typeof feeSplitsTable.$inferSelect;
export type VaultPosition = typeof vaultPositionsTable.$inferSelect;
export type CallerPayout = typeof callerPayoutsTable.$inferSelect;
export type CertificationAuditLog =
  typeof certificationAuditLogTable.$inferSelect;
export type AdminAuthChallenge = typeof adminAuthChallengesTable.$inferSelect;
export type TradingWalletTrade = typeof tradingWalletTradesTable.$inferSelect;
export type TradingWalletWatcherState =
  typeof tradingWalletWatcherStateTable.$inferSelect;
export type TradingPositionQuote = typeof tradingPositionQuotesTable.$inferSelect;
export type SmartMoneySwap = typeof smartMoneySwapsTable.$inferSelect;
export type CallOutcomeSnapshot =
  typeof callOutcomeSnapshotsTable.$inferSelect;
export type CallPeakObservation =
  typeof callPeakObservationsTable.$inferSelect;

// Read-only market research. No wallet identities or raw transactions.
export const heliusSwapWindowsTable = pgTable("helius_swap_windows", {
  id: serial("id").primaryKey(),
  mint: text("mint").notNull(),
  startSec: integer("start_sec").notNull(),
  endSec: integer("end_sec").notNull(),
  paginationToken: text("pagination_token"),
  pages: integer("pages").notNull().default(0),
  transactions: integer("transactions").notNull().default(0),
  complete: boolean("complete").notNull().default(false),
  retryAt: timestamp("retry_at").notNull().defaultNow(),
}, t => [uniqueIndex("helius_window_key").on(t.mint, t.startSec)]);

export const heliusSwapsTable = pgTable("helius_swaps", {
  id: serial("id").primaryKey(),
  mint: text("mint").notNull(),
  blockTime: integer("block_time").notNull(),
  slot: bigint("slot", { mode: "number" }).notNull(),
  txIndex: integer("tx_index").notNull(),
  logIndex: integer("log_index").notNull(),
  venue: text("venue").notNull(),
  buy: boolean("buy").notNull(),
  priceSol: doublePrecision("price_sol").notNull(),
  quoteLamports: text("quote_lamports").notNull(),
  baseAtoms: text("base_atoms").notNull(),
  decimals: integer("decimals").notNull(),
}, t => [
  uniqueIndex("helius_swap_key").on(t.mint, t.slot, t.txIndex, t.logIndex),
  index("helius_swap_time").on(t.mint, t.blockTime),
]);
