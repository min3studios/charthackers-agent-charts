// Purpose: Own CCXT's public multi-exchange Dataset service and scoped activation Layer.

import { join } from "node:path";
import { Context, Effect, Layer, Option, type Deferred } from "effect";
import { Home } from "@openchart/server/home";
import {
  ccxtBars,
  ccxtMarkets,
  ccxtOrderBook,
  ccxtTrades,
} from "@openchart/server/data/providers/ccxt/datasets/definitions";
import { makeDataset } from "@openchart/server/data/dataset/dataset";
import { configuredDatasets } from "@openchart/server/data/providers/configured";
import { type AccessCheckedDatasetProvider } from "@openchart/server/data/provider";
import {
  cachedSelectBars,
  selectBars,
  streamBars,
} from "@openchart/server/data/providers/ccxt/datasets/bars";
import {
  makeMarketCatalog,
  searchMarkets,
  selectMarkets,
} from "@openchart/server/data/providers/ccxt/datasets/markets";
import {
  selectTrades,
  streamTrades,
} from "@openchart/server/data/providers/ccxt/datasets/trades";
import {
  selectBook,
  streamBook,
} from "@openchart/server/data/providers/ccxt/datasets/orderbook";
import { feeds } from "@openchart/server/data/providers/ccxt/feed/feed";
import { config } from "./config";
import { makeExchanges, type CcxtOptions } from "./client";

export { config } from "./config";

/**
 * Public market data from many crypto exchanges through CCXT; no API key is
 * required. Each activation owns its exchange instances and closes them, with
 * their WebSocket subscriptions, when it retires. Market catalogs load on
 * first use and persist under the profile's `cache/ccxt/`, so later launches
 * search at once while stale catalogs refresh in the background.
 */
export class CcxtProvider extends Context.Service<
  CcxtProvider,
  AccessCheckedDatasetProvider
>()("data/providers/Ccxt") {
  /** Source-owned Feed bindings; construction acquires no resources. */
  static readonly feeds = feeds;

  /** Default Provider with the default exchanges and native CCXT I/O.
   * @example CcxtProvider.layer;
   */
  static readonly layer = CcxtProvider.makeLayer({});

  /** Build a Provider with injected exchanges for tests.
   * @example CcxtProvider.makeLayer({ exchanges: ["kraken"], create: () => fakeKraken });
   */
  static makeLayer(options: CcxtOptions) {
    const acquire = Effect.fn("CcxtProvider.acquire")(function* (
      retired: Deferred.Deferred<void>,
      options: CcxtOptions,
    ) {
      const exchanges = yield* makeExchanges(options);
      const catalog = yield* makeMarketCatalog(
        exchanges,
        options.catalogDirectory,
      );
      const bars = yield* makeDataset(ccxtBars, {
        select: (yield* cachedSelectBars((query) =>
          selectBars(exchanges, query),
        )).select,
        stream: (query) => streamBars(exchanges, query, retired, options),
      });
      const markets = yield* makeDataset(ccxtMarkets, {
        select: (query) => selectMarkets(exchanges, catalog, query),
        search: (query) => searchMarkets(exchanges, catalog, query),
      });
      const trades = yield* makeDataset(ccxtTrades, {
        select: (query) => selectTrades(exchanges, query, options),
        stream: (query) => streamTrades(exchanges, query, retired, options),
      });
      const orderBook = yield* makeDataset(ccxtOrderBook, {
        select: (query) => selectBook(exchanges, query),
        stream: (query) => streamBook(exchanges, query, retired, options),
      });
      return [bars, markets, trades, orderBook];
    });
    return Layer.effect(
      CcxtProvider,
      Effect.gen(function* () {
        const checkAccess = () =>
          Effect.succeed({ status: "granted" } as const);
        // Saved market catalogs live in the application profile when one exists.
        const home = yield* Effect.serviceOption(Home);
        const resolved: CcxtOptions = {
          ...options,
          catalogDirectory:
            options.catalogDirectory ??
            (Option.isSome(home)
              ? join(home.value.root, "cache", "ccxt")
              : undefined),
        };
        const stream = yield* configuredDatasets(
          config,
          (retired) => acquire(retired, resolved),
          checkAccess,
        );
        return {
          definitions: [ccxtBars, ccxtMarkets, ccxtTrades, ccxtOrderBook],
          watch: () => stream,
          checkAccess,
          refresh: () => Effect.void,
        };
      }),
    );
  }
}
