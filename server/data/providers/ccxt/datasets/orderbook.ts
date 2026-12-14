// Purpose: Read CCXT order-book snapshots and acquire sampled live book streams.

import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Queue,
  Stream,
  type Scope,
} from "effect";
import type { OrderBook } from "ccxt";
import { Monitoring } from "@openchart/server/monitoring";
import {
  DatasetFailure,
  DatasetReasons,
  type RowOf,
  type SelectQuery,
  type StreamQuery,
} from "@openchart/server/data/dataset";
import { ccxtOrderBook } from "@openchart/server/data/providers/ccxt/datasets/definitions";
import type {
  CcxtExchanges,
  CcxtOptions,
} from "@openchart/server/data/providers/ccxt/client";

type BookRow = RowOf<typeof ccxtOrderBook>;
type Level = BookRow["bids"][number];

const invalid = (cause: string) =>
  new DatasetFailure(new DatasetReasons.InvalidResult(), { cause });

/** The best `depth` levels of one side, as [price, amount] pairs. */
function levels(
  side: OrderBook["bids"],
  depth: number,
): Effect.Effect<Level[], DatasetFailure> {
  const result: Level[] = [];
  for (const level of side.slice(0, depth)) {
    const [price, amount] = level;
    if (
      typeof price !== "number" ||
      typeof amount !== "number" ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(amount) ||
      amount < 0
    )
      return Effect.fail(invalid("CCXT returned an unreadable book level."));
    result.push([price, amount]);
  }
  return Effect.succeed(result);
}

/** Decode one CCXT book, keeping its best `depth` levels per side. */
const bookRow = Effect.fn("Ccxt.bookRow")(function* (
  book: OrderBook,
  depth: number,
  asOf: number,
) {
  const time = book.timestamp;
  return {
    time: typeof time === "number" && Number.isSafeInteger(time) ? time : asOf,
    bids: yield* levels(book.bids, depth),
    asks: yield* levels(book.asks, depth),
    asOf,
  } satisfies BookRow;
});

/** Resolve the market and require book access, failing with a reason a chart can explain. */
const resolve = Effect.fn("Ccxt.resolveBook")(function* (
  exchanges: CcxtExchanges,
  query: { readonly exchange: string; readonly symbol: string },
  method: "fetchOrderBook" | "watchOrderBook",
) {
  const { markets } = yield* exchanges.markets(query.exchange);
  if (!Object.hasOwn(markets, query.symbol))
    return yield* Effect.fail(
      new DatasetFailure(new DatasetReasons.NotFound(), {
        cause: `${query.exchange} has no market ${query.symbol}.`,
      }),
    );
  const exchange = yield* exchanges.get(query.exchange);
  if (!exchange.has[method])
    return yield* Effect.fail(
      new DatasetFailure(new DatasetReasons.Unsupported(), {
        cause: `${query.exchange} has no public order book.`,
      }),
    );
  return exchange;
});

/** Read one REST snapshot of the book's best `depth` levels per side. The
 * exchange chooses how many levels it returns; never more than `depth` are kept.
 * @example const [book] = yield* selectBook(exchanges, {exchange: 'binance', symbol: 'BTC/USDT:USDT', depth: 50, count: 1});
 */
export const selectBook = Effect.fn("Ccxt.selectBook")(function* (
  exchanges: CcxtExchanges,
  query: SelectQuery<typeof ccxtOrderBook>,
) {
  yield* resolve(exchanges, query, "fetchOrderBook");
  const book = yield* exchanges.use(query.exchange, (exchange) =>
    exchange.fetchOrderBook(query.symbol),
  );
  return [yield* bookRow(book, query.depth, yield* Clock.currentTimeMillis)];
});

/** Default least time between delivered book snapshots. */
const defaultBookIntervalMs = 500;
/** A watched book reports healthy this long after each update. */
const watchValidFor = "60 seconds";

/** Acquire a live book subscription from the activation's shared CCXT Pro
 * book watch ({@link CcxtExchanges.watchOrderBook}). Books change many times a
 * second, so the stream samples: it delivers the newest book at most every
 * {@link CcxtOptions.bookIntervalMs}, and only after it changed. Each row is
 * the whole book's best `depth` levels, so a missed sample loses nothing.
 * Failures end the stream with an error; closing the scope leaves the shared
 * watch; retirement ends it after the queued snapshot.
 * @example const books = yield* streamBook(exchanges, {exchange: 'binance', symbol: 'BTC/USDT:USDT', depth: 50}, retired, {});
 */
export const streamBook = Effect.fn("Ccxt.streamBook")(function* (
  exchanges: CcxtExchanges,
  query: StreamQuery<typeof ccxtOrderBook>,
  retired: Deferred.Deferred<void>,
  options: CcxtOptions,
): Effect.fn.Return<
  Stream.Stream<BookRow, DatasetFailure>,
  DatasetFailure,
  Scope.Scope
> {
  yield* resolve(exchanges, query, "watchOrderBook");
  const checker = yield* Monitoring.check(
    `${query.exchange} ${query.symbol} order book`,
  );
  // One slot: a reader that falls behind only ever sees the newest book.
  const queue = yield* Queue.sliding<BookRow, DatasetFailure | Cause.Done>(1);
  yield* Effect.addFinalizer(() => Queue.shutdown(queue));
  let ending = false;
  // CCXT updates its maintained book in place, so track changes, not identity.
  let latest: OrderBook | undefined;
  let changed = false;
  const end = (failure: DatasetFailure) => {
    if (ending) return;
    ending = true;
    Queue.failCauseUnsafe(queue, Cause.fail(failure));
  };
  yield* exchanges.watchOrderBook(
    { exchange: query.exchange, symbol: query.symbol },
    {
      book: (book) =>
        Effect.sync(() => {
          latest = book;
          changed = true;
        }).pipe(
          Effect.andThen(
            checker.report({ state: "healthy" }, { validFor: watchValidFor }),
          ),
        ),
      fail: end,
    },
  );
  const period = options.bookIntervalMs ?? defaultBookIntervalMs;
  yield* Effect.gen(function* () {
    while (!ending) {
      const book = latest;
      if (book && changed) {
        changed = false;
        const row = yield* bookRow(
          book,
          query.depth,
          yield* Clock.currentTimeMillis,
        );
        if (!ending) Queue.offerUnsafe(queue, row);
      }
      yield* Effect.sleep(period);
    }
  }).pipe(
    Effect.catch((failure) => Effect.sync(() => end(failure))),
    Effect.forkScoped,
  );
  yield* Deferred.await(retired).pipe(
    Effect.andThen(
      Effect.sync(() => {
        ending = true;
        Queue.endUnsafe(queue);
      }),
    ),
    Effect.forkScoped,
  );
  return Stream.fromQueue(queue);
});
