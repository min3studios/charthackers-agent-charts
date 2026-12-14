// Purpose: Declare all CCXT Feed bindings beside their Dataset implementations.
import { ProviderId } from "@openchart/market";
import {
  datasetAdapter,
  type ProviderFeeds,
} from "@openchart/server/feed/adapter";
import {
  ccxtBars,
  ccxtMarkets,
  ccxtOrderBook,
  ccxtTrades,
} from "@openchart/server/data/providers/ccxt/datasets/definitions";
import { ccxtBarsFeed } from "./bars";
import { ccxtOrderBookSource, ccxtTradesSource } from "./orderflow";
import { ccxtSymbologyFeed } from "./symbology";

const providerId = ProviderId.make("ccxt");
/** Exact declarations and static capabilities, available before activation. */
export const feeds: ProviderFeeds = {
  bars: datasetAdapter(ccxtBars, (dataset) => ({
    provider: providerId,
    feed: ccxtBarsFeed(dataset, providerId),
  })),
  trades: datasetAdapter(ccxtTrades, (dataset) => ({
    provider: providerId,
    feed: ccxtTradesSource(dataset, providerId),
  })),
  orderBook: datasetAdapter(ccxtOrderBook, (dataset) => ({
    provider: providerId,
    feed: ccxtOrderBookSource(dataset, providerId),
  })),
  symbology: {
    ...datasetAdapter(ccxtMarkets, (dataset) =>
      ccxtSymbologyFeed(dataset, providerId),
    ),
    providerId,
    indexable: false,
  },
};
