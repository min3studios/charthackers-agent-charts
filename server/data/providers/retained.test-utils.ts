// Purpose: Let generic Feed and Tea tests use the retained, unregistered Provider adapters as fixtures.
import { BinanceProvider } from "@openchart/server/data/providers/binance/binance";
import { TradingViewProvider } from "@openchart/server/data/providers/tradingview/tradingview";
import { YFinanceProvider } from "@openchart/server/data/providers/yfinance/yfinance";

/**
 * The registry with Binance, Yahoo Finance and TradingView Feed bindings added
 * back. Production registers only CCXT; tests of generic machinery (index
 * jobs, merged search, venue tickers) still need an indexable provider and
 * several providers, which only these retained adapters supply. Use with
 * `vi.mock`; their listings stay retired for Bars routing unless the test also
 * mocks `retired.ts` with `retired.test-utils.ts`.
 * The factory imports this module itself because `vi.mock` is hoisted.
 * @example vi.mock("@openchart/server/data/providers", async (actual) => (await import("@openchart/server/data/providers/retained.test-utils")).withRetainedProviders(await actual()));
 */
export function withRetainedProviders<
  T extends { readonly providerFeeds: readonly unknown[] },
>(registry: T): T {
  return {
    ...registry,
    // Their original registration order, ahead of CCXT.
    providerFeeds: [
      BinanceProvider.feeds,
      YFinanceProvider.feeds,
      TradingViewProvider.feeds,
      ...registry.providerFeeds,
    ],
  };
}
