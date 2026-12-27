/**
 * GOAT tools that only look things up.
 *
 * GOAT sends and signs with the active wallet on its own, while our writes must go through
 * `executeWrite()` so that the confirmation queue and the treasury policy apply. The provider
 * therefore keeps only the tools listed here. A tool that a plugin adds later stays hidden until
 * someone has checked that it neither sends nor signs, and lists it.
 */
export const GOAT_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  // Core wallet and ERC-20
  "get_address",
  "get_chain",
  "get_balance",
  "get_token_info_by_ticker",
  "get_token_info_by_symbol",
  "get_token_balance",
  "get_token_total_supply",
  "get_token_allowance",
  "get_token_allowance_evm",
  "convert_to_base_unit",
  "convert_to_base_units",
  "convert_from_base_unit",
  "convert_from_base_units",
  // ERC-721, Ethereum only
  "get_BAYC_balance",
  "get_BAYC_total_supply",
  "get_PUNK_balance",
  "get_PUNK_total_supply",
  // ENS
  "get_address_from_ens",
  // DexScreener
  "dexscreener_get_pairs_by_chain_and_pair",
  "dexscreener_search_pairs",
  "dexscreener_get_token_pairs_by_token_address",
  // Quotes only
  "uniswap_get_quote",
  "0x_get_price",
  // CoinGecko
  "coingecko_get_trending_coins",
  "coingecko_get_coin_prices",
  "coingecko_search_coins",
  "coingecko_get_coin_price_by_contract_address",
  "coingecko_get_coin_data",
  "coingecko_get_historical_data",
  "coingecko_get_ohlc_data",
  "coingecko_get_trending_coin_categories",
  "coingecko_get_coin_categories",
  "coingecko_get_pool_data_by_pool_address",
  "coingecko_get_trending_pools",
  "coingecko_get_trending_pools_by_network",
  "coingecko_get_top_gainers_losers",
  "coingecko_get_token_data_by_token_address",
  "coingecko_get_tokens_info_by_pool_address",
]);
