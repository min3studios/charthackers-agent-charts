// Purpose: Declare all CCXT Feed bindings beside their Dataset implementations.
import { ProviderId } from "@openchart/market";
import {
  datasetAdapter,
  type ProviderFeeds,
} from "@openchart/server/feed/adapter";
import {
  ccxtBars,
  ccxtMarkets,
} from "@openchart/server/data/providers/ccxt/datasets/definitions";
import { ccxtBarsFeed } from "./bars";
import { ccxtSymbologyFeed } from "./symbology";

const providerId = ProviderId.make("ccxt");
/** Exact declarations and static capabilities, available before activation. */
export const feeds: ProviderFeeds = {
  bars: datasetAdapter(ccxtBars, (dataset) => ({
    provider: providerId,
    feed: ccxtBarsFeed(dataset, providerId),
  })),
  symbology: {
    ...datasetAdapter(ccxtMarkets, (dataset) =>
      ccxtSymbologyFeed(dataset, providerId),
    ),
    providerId,
    indexable: false,
  },
};
