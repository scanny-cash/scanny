// The card renderer keeps the token identity, warnings, risk rating and
// original caller visible. Only these optional lines can be customized.
export const SCAN_FIELDS = [
  { id: "price", label: "Token price", group: "Market", sample: "$0.000824" },
  { id: "marketCap", label: "Market cap", group: "Market", sample: "$824K" },
  { id: "liquidity", label: "Liquidity", group: "Market", sample: "$92.4K" },
  { id: "curve", label: "Bonding curve", group: "Market", sample: "82%" },
  { id: "fdv", label: "Fully diluted value", group: "Market", sample: "$824K" },
  { id: "volume", label: "24h volume & age", group: "Market", sample: "$1.2M · 3h" },
  { id: "flow", label: "5m activity", group: "Market", sample: "$22.6K · +4.8% · B 82 / S 36" },
  { id: "topHolders", label: "Top holders", group: "Holders", sample: "Top 10 · 16.2%" },
  { id: "holders", label: "Holder count & age", group: "Holders", sample: "2,436 · 9w" },
  { id: "earlyBuyers", label: "Early buyers", group: "Risk", sample: "38 of 62 holding · 12.6%" },
  { id: "webacyRisk", label: "Webacy risk", group: "Risk", sample: "18 / 100" },
  { id: "bundlers", label: "Bundlers", group: "Risk", sample: "7 · 9.4% → 3.1%" },
  { id: "snipers", label: "Snipers", group: "Risk", sample: "12 · 2.8%" },
  { id: "fresh", label: "Fresh wallets", group: "Risk", sample: "18 · 3.2%" },
  { id: "insiders", label: "Insiders", group: "Risk", sample: "4 · 1.8%" },
  { id: "dev", label: "Developer holdings", group: "Risk", sample: "1.2%" },
  { id: "dumpHold", label: "Sold vs holding", group: "Risk", sample: "8 sold · 4 holding" },
  { id: "taxes", label: "Taxes & fees", group: "Risk", sample: "Buy 0% · Sell 0% · Pool 0.25%" },
  { id: "deployer", label: "Deployer & DEX status", group: "Risk", sample: "7po…W32 · DEX paid" },
  { id: "chartLinks", label: "Chart links", group: "Links", sample: "DEX · Photon" },
  { id: "moreLinks", label: "Explorer & social links", group: "Links", sample: "Birdeye · Solscan · RugCheck" },
];

const allowed = new Set(SCAN_FIELDS.map(f => f.id));
export const DEFAULT_FIELDS = SCAN_FIELDS.map(f => f.id)
  .filter(id => !["price", "marketCap", "liquidity"].includes(id));

export function isScanFieldList(value) {
  return Array.isArray(value) && value.length <= allowed.size &&
    new Set(value).size === value.length && value.every(id => allowed.has(id));
}
