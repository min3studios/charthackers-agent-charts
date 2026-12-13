// Purpose: Keep permanently retired provider identities outside active registration.
import type { ProviderId } from "@openchart/market";

// Saved listings keep their original identity; retirement never remaps or deletes them.
// CCXT replaced Binance, Yahoo Finance and TradingView market data; their
// source stays in this directory, unregistered.
const retiredProviders: ReadonlySet<string> = new Set([
  "openchart",
  "binance",
  "yfinance",
  "tradingview",
]);

/** Whether this source has permanently stopped serving data, independently of configuration.
 * @example isRetiredProvider(ProviderId.make("openchart")); // true
 */
export function isRetiredProvider(provider: ProviderId): boolean {
  return retiredProviders.has(provider);
}
