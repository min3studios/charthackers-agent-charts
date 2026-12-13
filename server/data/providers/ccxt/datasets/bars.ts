// Purpose: Read paginated CCXT OHLCV and acquire bounded live candle streams.

import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Queue,
  Stream,
  type Scope,
} from "effect";
import type { OHLCV } from "ccxt";
import { cacheHistory } from "@openchart/server/feed/bar/history-cache";
import { Monitoring } from "@openchart/server/monitoring";
import {
  DatasetFailure,
  DatasetReasons,
  type RowOf,
  type SelectQuery,
  type SelectResult,
  type StreamQuery,
} from "@openchart/server/data/dataset";
import {
  ccxtBars,
  type CcxtTimeframe,
} from "@openchart/server/data/providers/ccxt/datasets/definitions";
import {
  ohlcvPageLimit,
  type CcxtExchanges,
  type CcxtOptions,
} from "@openchart/server/data/providers/ccxt/client";

type Bar = RowOf<typeof ccxtBars>;
type Frame = SelectResult<typeof ccxtBars>;

const day = 86_400_000;
/** Fixed bucket lengths; months use the calendar in {@link bucketEnd}. */
const durations: Record<Exclude<CcxtTimeframe, "1M">, number> = {
  "1s": 1000,
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": day,
  "1w": 7 * day,
};

/** Exclusive end of the bucket opening at `time`; months end on the next UTC month. */
export function bucketEnd(time: number, timeframe: CcxtTimeframe): number {
  if (timeframe !== "1M") return time + durations[timeframe];
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

/** Shortest bucket length, so a span of n buckets holds at most n + 1 opens. */
const shortest = (timeframe: CcxtTimeframe) =>
  timeframe === "1M" ? 28 * day : durations[timeframe];
/** Longest bucket length, for cache freshness margins. */
const longest = (timeframe: CcxtTimeframe) =>
  timeframe === "1M" ? 31 * day : durations[timeframe];

function frame(rows: readonly Bar[]): Frame {
  return ccxtBars.frame.create({ labels: {}, rows });
}

const invalid = (cause: string) =>
  new DatasetFailure(new DatasetReasons.InvalidResult(), { cause });

/** Decode one CCXT candle. Missing values are IncompleteData: CCXT reports
 * absent fields as undefined and OHLCV is never filled in.
 */
function candleRow(
  candle: OHLCV,
  timeframe: CcxtTimeframe,
  asOf: number,
): Effect.Effect<Bar, DatasetFailure> {
  if (!Array.isArray(candle) || candle.length < 6)
    return Effect.fail(invalid("CCXT returned a malformed candle."));
  const [time, open, high, low, close, volume] = candle;
  if (
    time === undefined ||
    open === undefined ||
    high === undefined ||
    low === undefined ||
    close === undefined ||
    volume === undefined
  )
    return Effect.fail(
      new DatasetFailure(new DatasetReasons.IncompleteData(), {
        cause: "CCXT returned a candle with missing values.",
      }),
    );
  if (
    !Number.isSafeInteger(time) ||
    ![open, high, low, close, volume].every(Number.isFinite) ||
    volume < 0
  )
    return Effect.fail(invalid("CCXT returned an unreadable candle."));
  return Effect.succeed({
    time,
    open,
    high,
    low,
    close,
    volume,
    final: bucketEnd(time, timeframe) <= asOf,
    asOf,
  });
}

/** Decode candles that must ascend strictly by time. */
const candleRows = Effect.fn("Ccxt.candleRows")(function* (
  candles: readonly OHLCV[],
  timeframe: CcxtTimeframe,
  asOf: number,
) {
  const rows: Bar[] = [];
  for (const candle of candles) {
    const row = yield* candleRow(candle, timeframe, asOf);
    if (rows.length && row.time <= rows[rows.length - 1]!.time)
      return yield* Effect.fail(invalid("CCXT returned unordered candles."));
    rows.push(row);
  }
  return rows;
});

/** Resolve the exchange and market behind a query, or fail with the reason a
 * chart can explain: unknown market NotFound, missing OHLCV or timeframe Unsupported.
 */
const resolve = Effect.fn("Ccxt.resolveMarket")(function* (
  exchanges: CcxtExchanges,
  query: {
    readonly exchange: string;
    readonly symbol: string;
    readonly timeframe: CcxtTimeframe;
  },
) {
  const { markets } = yield* exchanges.markets(query.exchange);
  const market = Object.hasOwn(markets, query.symbol)
    ? markets[query.symbol]
    : undefined;
  if (!market)
    return yield* Effect.fail(
      new DatasetFailure(new DatasetReasons.NotFound(), {
        cause: `${query.exchange} has no market ${query.symbol}.`,
      }),
    );
  const exchange = yield* exchanges.get(query.exchange);
  if (!exchange.has.fetchOHLCV || !exchange.timeframes?.[query.timeframe])
    return yield* Effect.fail(
      new DatasetFailure(new DatasetReasons.Unsupported(), {
        cause: `${query.exchange} has no ${query.timeframe} OHLCV.`,
      }),
    );
  return { exchange, market };
});

/** Share historical spans within one ready Dataset; recent buckets remain source reads.
 * Create inside the Provider activation and install behind makeDataset admission.
 * @example const { select } = yield* cachedSelectBars((query) => selectBars(exchanges, query));
 */
export const cachedSelectBars = Effect.fn("Ccxt.cachedSelectBars")(function* (
  read: (
    query: SelectQuery<typeof ccxtBars>,
  ) => Effect.Effect<Frame, DatasetFailure>,
) {
  return yield* cacheHistory(read, {
    isFinal: (row) => row.final === true,
    // Keep the current and preceding bucket fresh.
    window: (query, now) => ({
      from: 0,
      to: now - 2 * longest(query.timeframe),
    }),
  });
});

/** Read actual candles in ascending time. With `from`, pages forward until
 * `to` or `count`; with only `count`, reads windows backward from `to` until
 * `count` rows. Each page asks for no more buckets than the span holds and
 * continues after the last candle, so silent caps never skip data; paging
 * stops once the next bucket would open at or after `to`. A backward window
 * holds the buckets still needed; an empty one widens to one, then up to
 * eight pages before it ends retained history, so quiet periods do not. An exchange that
 * ignores `since` ends the read.
 * @example const data = yield* selectBars(exchanges, {exchange: 'kraken', symbol: 'BTC/USD', timeframe: '1h', time: {}, count: 500});
 */
export const selectBars = Effect.fn("Ccxt.selectBars")(function* (
  exchanges: CcxtExchanges,
  query: SelectQuery<typeof ccxtBars>,
) {
  if (query.time.from === undefined && query.count === undefined)
    return yield* Effect.fail(
      new DatasetFailure(
        new DatasetReasons.InvalidQuery({
          detail: "CCXT bars require a start or count.",
        }),
      ),
    );
  const { exchange, market } = yield* resolve(exchanges, query);
  const pageLimit = ohlcvPageLimit(exchange, market);
  const end = query.time.to ?? (yield* Clock.currentTimeMillis);
  const readSpan = Effect.fn("Ccxt.readSpan")(function* (
    from: number,
    to: number,
    max: number | undefined,
  ) {
    const rows: Bar[] = [];
    let cursor = from;
    while (cursor < to && (max === undefined || rows.length < max)) {
      const since = cursor;
      // The bucket containing `since` may come back too, hence one extra.
      const buckets = Math.ceil((to - cursor) / shortest(query.timeframe)) + 1;
      const limit = Math.min(
        pageLimit,
        buckets,
        max === undefined ? buckets : max - rows.length,
      );
      const candles = yield* exchanges.use(query.exchange, (exchange) =>
        exchange.fetchOHLCV(query.symbol, query.timeframe, since, limit),
      );
      const page = yield* candleRows(
        candles,
        query.timeframe,
        yield* Clock.currentTimeMillis,
      );
      const last = page[page.length - 1];
      // Empty: history is exhausted. Behind the cursor: since was ignored.
      if (!last || last.time < cursor) break;
      for (const row of page) {
        // Some exchanges also return the bucket containing since.
        if (row.time < cursor || row.time >= to) continue;
        if (max !== undefined && rows.length >= max) break;
        rows.push(row);
      }
      // Nothing more can open inside the span.
      if (bucketEnd(last.time, query.timeframe) >= to) break;
      cursor = last.time + 1;
    }
    return rows;
  });
  if (query.time.from !== undefined)
    return frame(yield* readSpan(query.time.from, end, query.count));
  const count = query.count!;
  const chunks: Bar[][] = [];
  let total = 0;
  let cursor = end;
  while (total < count && cursor > 0) {
    const remaining = count - total;
    let start = cursor;
    let rows: Bar[] = [];
    // Exchanges omit candles without trades: an empty window widens to a
    // page, then doubles, before it ends retained history.
    const widths = [remaining, ...[1, 2, 4, 8].map((n) => n * pageLimit)];
    for (const buckets of widths.filter(
      (width, index) => index === 0 || width > remaining,
    )) {
      start = Math.max(0, cursor - buckets * longest(query.timeframe));
      rows = yield* readSpan(start, cursor, undefined);
      if (rows.length > 0) break;
    }
    if (rows.length === 0) break;
    const kept = rows.slice(Math.max(0, rows.length - remaining));
    chunks.unshift(kept);
    total += kept.length;
    cursor = start;
  }
  return frame(chunks.flat());
});

/** Default poll period for exchanges without `watchOHLCV`. */
const defaultPollMs = 10_000;
/** A watched market reports healthy this long after each update; quiet markets lapse to unknown. */
const watchValidFor = "60 seconds";

/** Acquire a live candle subscription; candles buffer before consumption.
 * Exchanges with `watchOHLCV` listen to the activation's shared CCXT Pro
 * watch ({@link CcxtExchanges.watchCandles}), joined before the caller reads
 * its snapshot; others poll the latest two candles. Every row carries full
 * bucket state, so later rows replace earlier ones. Overflow and unrecovered
 * failures end the stream with an error so the consumer reconnects; closing
 * the scope leaves the shared watch. Retirement stops admission and drains
 * accepted rows before normal completion. Reports a Monitoring check healthy
 * after each successful update.
 * @example const updates = yield* streamBars(exchanges, {exchange: 'kraken', symbol: 'BTC/USD', timeframe: '1m'}, retired, {});
 */
export const streamBars = Effect.fn("Ccxt.streamBars")(function* (
  exchanges: CcxtExchanges,
  query: StreamQuery<typeof ccxtBars>,
  retired: Deferred.Deferred<void>,
  options: CcxtOptions,
): Effect.fn.Return<
  Stream.Stream<Frame, DatasetFailure>,
  DatasetFailure,
  Scope.Scope
> {
  const { exchange, market } = yield* resolve(exchanges, query);
  const { symbol, timeframe } = query;
  const checker = yield* Monitoring.check(
    `${query.exchange} ${symbol} ${timeframe}`,
  );
  const queue = yield* Queue.make<Frame, DatasetFailure | Cause.Done>({
    capacity: options.bufferCapacity ?? 256,
  });
  yield* Effect.addFinalizer(() => Queue.shutdown(queue));
  let ending = false;
  const end = (failure: DatasetFailure) => {
    if (ending) return;
    // An ended stream ignores later candles from the shared watch.
    ending = true;
    Queue.failCauseUnsafe(queue, Cause.fail(failure));
  };
  const offer = Effect.fn("Ccxt.offerCandles")(function* (
    candles: readonly OHLCV[],
  ) {
    if (ending) return;
    const rows = yield* candleRows(
      candles,
      timeframe,
      yield* Clock.currentTimeMillis,
    );
    if (ending || rows.length === 0) return;
    if (!Queue.offerUnsafe(queue, frame(rows)))
      return yield* Effect.fail(
        new DatasetFailure(
          new DatasetReasons.StreamInterrupted({ kind: "overflow" }),
        ),
      );
  });
  if (exchange.has.watchOHLCV) {
    yield* exchanges.watchCandles(
      {
        exchange: query.exchange,
        symbol,
        timeframe,
        backfillLimit: ohlcvPageLimit(exchange, market),
      },
      {
        candles: (candles) =>
          Effect.gen(function* () {
            yield* offer(candles);
            yield* checker.report(
              { state: "healthy" },
              { validFor: watchValidFor },
            );
          }).pipe(Effect.catch((failure) => Effect.sync(() => end(failure)))),
        fail: end,
      },
    );
  } else {
    const period = options.pollIntervalMs ?? defaultPollMs;
    yield* Effect.gen(function* () {
      // Retirement ends polling; the scope interrupts it otherwise.
      while (!ending) {
        yield* Effect.sleep(period);
        const candles = yield* exchanges.use(query.exchange, (exchange) =>
          exchange.fetchOHLCV(symbol, timeframe, undefined, 2),
        );
        yield* offer(candles);
        yield* checker.report({ state: "healthy" }, { validFor: 3 * period });
      }
    }).pipe(
      Effect.catch((failure) => Effect.sync(() => end(failure))),
      Effect.forkScoped,
    );
  }
  yield* Deferred.await(retired).pipe(
    Effect.andThen(
      Effect.sync(() => {
        // Stop admission before ending the queue; accepted updates remain readable.
        ending = true;
        Queue.endUnsafe(queue);
      }),
    ),
    Effect.forkScoped,
  );
  return Stream.fromQueue(queue);
});
