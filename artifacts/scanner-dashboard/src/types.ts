export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface DiscordEmbedPayload {
  title: string;
  url: string;
  description: string;
  color: number;
  thumbnailUrl?: string;
  fields: DiscordEmbedField[];
  footerText: string;
  timestamp: string;
}

export interface LiveTokenScan {
  mint: string;
  symbol: string;
  name: string;
  dexId: string | null;
  priceUsd: number;
  marketCapUsd: number;
  liquidityUsd: number;
  volume5mUsd: number;
  volume1hUsd: number;
  volume24hUsd: number;
  priceChange5m: number;
  priceChange1h: number;
  priceChange24h: number;
  buys24h: number;
  sells24h: number;
  top10HolderPct: number | null;
  solanaTrackerMetrics?: {
    pumpCurvePct: number | null;
    holderCount: number | null;
    topHolderPercentages: number[];
    averageTopHolderAgeWeeks: number | null;
    snipers: { count: number | null; percentage: number | null };
    bundlers: {
      count: number | null;
      percentage: number | null;
      initialPercentage: number | null;
    };
    insiders: { count: number | null; percentage: number | null };
    freshWallets: {
      count: number | null;
      percentage: number | null;
      initialPercentage: number | null;
    };
    devPercentage: number | null;
  } | null;
  analyticsWarning?: string | null;
  riskScore: number | null;
  riskLevel: "low" | "medium" | "high" | "critical";
  riskFlags: string[];
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
  lpBurnedPct: number | null;
  isPumpFun: boolean;
  dataSources: string[];
  links: {
    dexscreener: string;
    birdeye: string;
    solscan: string;
    rugcheck: string;
    pumpfun: string;
    photon: string;
  };
}

export interface CallerRecord {
  id: number;
  discordUserId: string;
  username: string;
  displayName: string;
  payoutWallet: string | null;
  certificationStatus: "unqualified" | "eligible" | "certified" | "revoked";
  certifiedAt: string | null;
  certifiedBy: string | null;
  certificationNotes: string | null;
}

export interface CertificationEval {
  totalCallsInWindow: number;
  qualifyingCallsCount: number;
  pendingAgeCallsCount: number;
  positiveCallsCount: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  meetsCallCount: boolean;
  meetsHitRate: boolean;
  meetsAggregateReturn: boolean;
  meetsAllAutomatedCriteria: boolean;
  failureReasons: string[];
}

export interface LeaderboardEntry {
  rank: number;
  caller: CallerRecord;
  totalCalls: number;
  qualifyingCalls: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  certification: CertificationEval;
}

export interface VaultItem {
  id: number;
  slug: string;
  name: string;
  walletAddress: string;
  strategy: string;
  balanceLamports: number;
  allocatedLamports: number;
  totalDepositedLamports: number;
  realizedPnlLamports: number;
  totalCallerPayoutsLamports: number;
  balanceSol: number;
  allocatedSol: number;
  totalDepositedSol: number;
  realizedPnlSol: number;
  totalCallerPayoutsSol: number;
  allocationPerTradeBps: number;
  isActive: boolean;
}

export interface VaultPositionItem {
  id: number;
  vaultId: number;
  vaultName: string;
  callId: number;
  callerId: number;
  callerUsername: string;
  mint: string;
  symbol: string;
  status: "open" | "closed";
  entryPriceUsd: number;
  currentPriceUsd: number;
  exitPriceUsd: number | null;
  costBasisSol: number;
  entryFeeSol: number;
  exitFeeSol: number;
  grossProceedsSol: number | null;
  realizedNetProfitSol: number | null;
  callerPayoutSol: number;
  vaultRetainedSol: number;
  openedAt: string;
  closedAt: string | null;
}

export interface FeeSplitItem {
  id: number;
  sourceLabel: string;
  sourceTxSignature: string | null;
  grossAmountLamports: number;
  carryInRemainderLamports: number;
  perVaultLamports: number;
  carryOutRemainderLamports: number;
  vaultAllocations: Array<{
    vaultId: number;
    vaultSlug: string;
    vaultName: string;
    walletAddress: string;
    amountLamports: number;
  }>;
  createdAt: string;
}

export interface CallerPayoutItem {
  id: number;
  callerId: number;
  callerUsername: string;
  vaultId: number;
  vaultName: string;
  positionId: number;
  realizedNetProfitSol: number;
  payoutSol: number;
  shareBps: number;
  status: string;
  payoutWallet: string | null;
  createdAt: string;
}

export interface OverviewResponse {
  botStatus: {
    discord: {
      connected: boolean;
      mode: "live_discord" | "simulator_ready";
      botTag: string | null;
      guildCount: number;
      lastError: string | null;
    };
    telegram: {
      connected: boolean;
      botTag: string | null;
      lastError: string | null;
    };
  };
  counts: {
    totalCallers: number;
    certifiedCallers: number;
    eligibleCallers: number;
    recentScans: number;
    openPositions: number;
  };
  treasury: {
    config: {
      feeCollectorWallet: string;
      fundingPlatform: string;
      fundingTokenMint: string | null;
      callerProfitShareBps: number;
      simulatedSlippageBps: number;
      simulatedDexFeeBps: number;
      solPriceUsd: number;
      undistributedRemainderLamports: number;
    };
    totals: {
      totalVaultBalanceSol: number;
      totalAllocatedSol: number;
      totalDepositedSol: number;
      totalRealizedPnlSol: number;
      totalCallerPayoutsSol: number;
      undistributedRemainderLamports: number;
    };
  };
  topCallers: LeaderboardEntry[];
}
