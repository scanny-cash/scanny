export function marketFixture(mint: string, price: number, liquidity: number | null, pool = "A".repeat(32), quote = false) {
  const tokenId = "solana_" + mint, poolId = "solana_" + pool;
  return {
    data: [{ id: tokenId, attributes: { address: mint, name: "Test", symbol: "TEST", price_usd: String(price),
      market_cap_usd: "100000", launchpad_details: { completed: false, migrated_destination_pool_address: "" } },
      relationships: { top_pools: { data: [{ id: poolId }] } } }],
    included: [{ id: poolId, attributes: { address: pool, reserve_in_usd: liquidity === null ? null : String(liquidity),
      base_token_price_usd: quote ? "999" : String(price), quote_token_price_usd: quote ? String(price) : "999" },
      relationships: { [quote ? "quote_token" : "base_token"]: { data: { id: tokenId } }, dex: { data: { id: "pumpswap" } } } }],
  };
}
