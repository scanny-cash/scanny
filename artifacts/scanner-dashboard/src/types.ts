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
  totalCallsCount: number;
  positiveCallsCount: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  meetsCallCount: boolean;
  meetsHitRate: boolean;
  meetsAllAutomatedCriteria: boolean;
  failureReasons: string[];
}

export interface LeaderboardEntry {
  rank: number;
  caller: CallerRecord;
  totalCalls: number;
  allTimeCalls: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  certification: CertificationEval;
}

export interface CalloutFeedEntry {
  id: number;
  mint: string;
  symbol: string;
  name: string;
  entryPriceUsd: number;
  entryMarketCapUsd: number;
  currentPriceUsd: number;
  currentMarketCapUsd: number;
  athMultiplier: number;
  currentMultiplier: number;
  netReturnPct: number | null;
  calledAt: string;
  caller: {
    username: string;
    displayName: string;
    certificationStatus: CallerRecord["certificationStatus"];
  } | null;
}

export interface OverviewResponse {
  botStatus: {
    discord: {
      connected: boolean;
      mode: "live_discord" | "offline";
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
    recentCallouts: number;
  };
  topCallers: LeaderboardEntry[];
}
