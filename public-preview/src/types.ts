export type CertificationStatus =
  "unqualified" | "eligible" | "certified" | "revoked";

export interface CalloutFeedEntry {
  mint: string;
  symbol: string;
  name: string;
  entryMarketCapUsd: number;
  currentMarketCapUsd: number;
  athMultiplier: number;
  currentMultiplier: number;
  netReturnPct: number | null;
  calledAt: string;
  caller: {
    username: string;
    displayName: string;
    certificationStatus: CertificationStatus;
  } | null;
}
