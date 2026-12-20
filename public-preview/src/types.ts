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
    certificationStatus: "unqualified" | "eligible" | "certified" | "revoked";
  } | null;
}
