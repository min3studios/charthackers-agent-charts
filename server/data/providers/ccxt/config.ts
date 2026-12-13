// Purpose: Read CCXT's public data setting and own the default exchange set; no credential is required.
import { providerEnabled } from "@openchart/server/data/providers/configured";

/** CCXT public market data is enabled by default. */
export const config = providerEnabled("ccxt");

/**
 * Exchanges searched and charted by default: large public venues whose CCXT
 * implementations serve unauthenticated markets and OHLCV. Ids are listing
 * identities (`Listing.venue`), so removing one retires saved charts on it.
 */
export const defaultExchanges = [
  "binance",
  "bybit",
  "okx",
  "coinbase",
  "kraken",
  "bitget",
  "kucoin",
  "gate",
] as const;
