// Purpose: Register data Providers and their Feed bindings once for application composition.
import { Effect, Layer, Schema, Struct } from "effect";
import { BinanceProvider } from "@openchart/server/data/providers/binance/binance";
import { CcxtProvider } from "@openchart/server/data/providers/ccxt/ccxt";
import { YFinanceProvider } from "@openchart/server/data/providers/yfinance/yfinance";
import { TradingViewProvider } from "@openchart/server/data/providers/tradingview/tradingview";
import { WorkspaceDatasetsProvider } from "@openchart/server/data/providers/local/workspace/workspace";
export {
  BinanceProvider,
  CcxtProvider,
  YFinanceProvider,
  TradingViewProvider,
  WorkspaceDatasetsProvider,
};

// CCXT is the only market-data source. Binance, Yahoo and TradingView keep
// their source for reference but are not registered; `retired.ts` retires
// their saved listings.
const providers = [CcxtProvider, WorkspaceDatasetsProvider] as const;

/** Ready Provider services; application composition supplies their shared dependencies. */
export const dataProviders = Effect.all(providers);

const accessChecked = {
  ccxt: CcxtProvider,
};
/** Access-checked Providers by Settings ID, independent of ready datasets. */
export const accessCheckedDataProviders = Effect.all(accessChecked);
/** Settings IDs of access-checked Providers. */
export const AccessCheckedProviderId = Schema.Literals(
  Struct.keys(accessChecked),
);

/** Static Layers own Provider activation, independent of Feed provisioning. */
export const dataProviderLayer = Layer.mergeAll(
  Layer.empty,
  ...providers.map((provider) => provider.layer),
);
/** All source-specific adaptation is supplied by the registered Providers. */
export const providerFeeds = providers.map((provider) => provider.feeds);
