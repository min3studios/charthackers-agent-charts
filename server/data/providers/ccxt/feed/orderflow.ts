// Purpose: Adapt CCXT trades and order books to the order-flow Feed sources.
import { Clock, Effect, Stream } from "effect";
import { FeedReasons } from "@openchart/feed";
import type { Listing, ProviderId } from "@openchart/market";
import { takeRows } from "@openchart/timeseries";
import type { Dataset } from "@openchart/server/data/dataset";
import { datasetFailure, feedError } from "@openchart/server/feed/errors";
import type {
  OrderBookSource,
  TradesSource,
} from "@openchart/server/feed/orderflow/service";
import type {
  ccxtOrderBook,
  ccxtTrades,
} from "@openchart/server/data/providers/ccxt/datasets/definitions";
import { describeExchange } from "@openchart/server/data/providers/ccxt/client";

/** Trades in one snapshot when the request names no limit. */
const defaultTradesLimit = 1000;

const has = (listing: Listing, method: string) => {
  const exchange = listing.venue ? describeExchange(listing.venue) : undefined;
  return exchange?.has[method] === true;
};

/** Adapt exactly the CCXT trades declaration. The listing's venue names the
 * exchange. Live sessions subscribe before reading the snapshot, then pass
 * on only trades newer than it: trades at the snapshot's last millisecond
 * that it already holds are dropped by id.
 * @example const source = ccxtTradesSource(dataset, providerId);
 */
export function ccxtTradesSource(
  dataset: Dataset<typeof ccxtTrades>,
  providerId: ProviderId,
): TradesSource {
  const unsupported = () =>
    feedError(new FeedReasons.Unsupported({ provider: providerId }));
  return {
    supports: (listing) => has(listing, "fetchTrades"),
    observe: Effect.fn("ccxtTrades.observe")(function* (request) {
      const exchange = request.listing.venue;
      if (!exchange || !has(request.listing, "fetchTrades"))
        return yield* Effect.fail(unsupported());
      const key = { exchange, symbol: request.listing.symbol };
      const live = request.to === "now";
      // Subscribe before the snapshot so no trade between them is lost.
      const updates = live
        ? yield* dataset
            .stream(key)
            .pipe(Effect.mapError(datasetFailure(providerId)))
        : undefined;
      const data = yield* dataset
        .select({
          ...key,
          // A live snapshot starts from the newest page, which every exchange serves.
          time: {
            ...(request.from === undefined ? {} : { from: request.from }),
            ...(live ? {} : { to: request.to as number }),
          },
          count: request.limit ?? defaultTradesLimit,
        })
        .pipe(Effect.mapError(datasetFailure(providerId)));
      const last = data.get(data.numRows - 1)?.time;
      const to = live
        ? Math.max(yield* Clock.currentTimeMillis, (last ?? 0) + 1)
        : (request.to as number);
      const snapshot = { to, data };
      if (!updates) return { snapshot };
      // The newest delivered time and the trade ids delivered at it.
      let newest = last ?? -Infinity;
      let atNewest = new Set(
        [...data].filter(({ time }) => time === newest).map(({ id }) => id),
      );
      return {
        snapshot,
        updates: updates.pipe(
          Stream.mapError(datasetFailure(providerId)),
          Stream.map((frame) =>
            takeRows(
              frame,
              [...frame].flatMap(({ time, id }, index) => {
                if (time < newest || (time === newest && atNewest.has(id)))
                  return [];
                if (time > newest) {
                  newest = time;
                  atNewest = new Set();
                }
                atNewest.add(id);
                return [index];
              }),
            ),
          ),
          Stream.filter((frame) => frame.numRows > 0),
        ),
      };
    }),
  };
}

/** Adapt exactly the CCXT order-book declaration. A live session subscribes
 * first, then reads one REST snapshot; every update is a whole book.
 * @example const source = ccxtOrderBookSource(dataset, providerId);
 */
export function ccxtOrderBookSource(
  dataset: Dataset<typeof ccxtOrderBook>,
  providerId: ProviderId,
): OrderBookSource {
  const book = ({
    time,
    bids,
    asks,
  }: {
    readonly time: number;
    readonly bids: readonly (readonly [number, number])[];
    readonly asks: readonly (readonly [number, number])[];
  }) => ({ time, bids, asks });
  return {
    supports: (listing) => has(listing, "fetchOrderBook"),
    observe: Effect.fn("ccxtOrderBook.observe")(function* (request) {
      const exchange = request.listing.venue;
      if (!exchange || !has(request.listing, "fetchOrderBook"))
        return yield* Effect.fail(
          feedError(new FeedReasons.Unsupported({ provider: providerId })),
        );
      const key = {
        exchange,
        symbol: request.listing.symbol,
        depth: request.depth,
      };
      const updates = request.live
        ? yield* dataset
            .stream(key)
            .pipe(Effect.mapError(datasetFailure(providerId)))
        : undefined;
      const [first] = yield* dataset
        .select({ ...key, count: 1 })
        .pipe(Effect.mapError(datasetFailure(providerId)));
      if (!first)
        return yield* Effect.fail(
          feedError(
            new FeedReasons.SourceUnavailable({ provider: providerId }),
          ),
        );
      const snapshot = book(first);
      if (!updates) return { snapshot };
      return {
        snapshot,
        updates: updates.pipe(
          Stream.mapError(datasetFailure(providerId)),
          Stream.map(book),
        ),
      };
    }),
  };
}
