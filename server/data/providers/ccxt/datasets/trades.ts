// Purpose: Read recent CCXT public trades and acquire bounded live trade streams.

import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Queue,
  Stream,
  type Scope,
} from "effect";
import type { Trade } from "ccxt";
import { Monitoring } from "@openchart/server/monitoring";
import {
  DatasetFailure,
  DatasetReasons,
  type RowOf,
  type SelectQuery,
  type SelectResult,
  type StreamQuery,
} from "@openchart/server/data/dataset";
import { ccxtTrades } from "@openchart/server/data/providers/ccxt/datasets/definitions";
import type {
  CcxtExchanges,
  CcxtOptions,
} from "@openchart/server/data/providers/ccxt/client";

type TradeRow = RowOf<typeof ccxtTrades>;
type Frame = SelectResult<typeof ccxtTrades>;

/** Trades per REST page: the smallest cap among supported exchanges (OKX). */
export const tradesPageLimit = 500;
/** REST pages one history read may spend before it stops reaching back.
 * Exchanges rate-limit trade history heavily (Binance allows about one page
 * per 1.5 s), so deeper history costs seconds per page.
 */
const defaultHistoryPages = 8;
/** First backward window; later windows adapt to the observed trade rate. */
const firstWindowMs = 60_000;
const day = 86_400_000;

/** Trades share milliseconds, so trade frames allow duplicate times. */
function frame(rows: readonly TradeRow[]): Frame {
  return ccxtTrades.frame.create(
    { labels: {}, rows },
    { allowDuplicateTimes: true },
  );
}

const invalid = (cause: string) =>
  new DatasetFailure(new DatasetReasons.InvalidResult(), { cause });

/** Decode one CCXT trade; trades are never filled in or invented. */
function tradeRow(
  trade: Trade,
  asOf: number,
): Effect.Effect<TradeRow, DatasetFailure> {
  const { timestamp: time, price, amount } = trade;
  if (time === undefined || price === undefined || amount === undefined)
    return Effect.fail(
      new DatasetFailure(new DatasetReasons.IncompleteData(), {
        cause: "CCXT returned a trade with missing values.",
      }),
    );
  if (
    !Number.isSafeInteger(time) ||
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(amount) ||
    amount < 0
  )
    return Effect.fail(invalid("CCXT returned an unreadable trade."));
  return Effect.succeed({
    time,
    price,
    amount,
    side:
      trade.side === "buy" || trade.side === "sell" ? trade.side : "unknown",
    id: trade.id ?? `${time}:${price}:${amount}:${trade.side}`,
    asOf,
  });
}

/** Decode trades in time order; equal times keep the exchange's order. */
const tradeRows = Effect.fn("Ccxt.tradeRows")(function* (
  trades: readonly Trade[],
  asOf: number,
) {
  const rows: TradeRow[] = [];
  for (const trade of trades) rows.push(yield* tradeRow(trade, asOf));
  // Stable sort: exchanges return ascending pages, but never trust it.
  return rows.sort((a, b) => a.time - b.time);
});

/** Resolve the market and require trade access, failing with a reason a chart can explain. */
const resolve = Effect.fn("Ccxt.resolveTrades")(function* (
  exchanges: CcxtExchanges,
  query: { readonly exchange: string; readonly symbol: string },
  method: "fetchTrades" | "watchTrades",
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
        cause: `${query.exchange} has no public trades.`,
      }),
    );
  return exchange;
});

/** Read the most recent trades, reaching back from `time.to` (or now) towards
 * `time.from` until `count` rows. Without `to`, the exchange's newest page
 * comes first; older trades then arrive in backward time windows sized to
 * about one page each, every window read completely before the next. The
 * result therefore always covers an unbroken span ending at `to`, and its
 * first row marks how far back the data is complete. Reading stops at the
 * page budget ({@link CcxtOptions.tradesHistoryPages}), or at a window with
 * no older trades: an exchange that ignores `since` answers with newer
 * trades, and a quiet window cannot prove it was read, so neither claims
 * coverage.
 * @example const recent = yield* selectTrades(exchanges, {exchange: 'binance', symbol: 'BTC/USDT:USDT', time: {}, count: 1000}, {});
 */
export const selectTrades = Effect.fn("Ccxt.selectTrades")(function* (
  exchanges: CcxtExchanges,
  query: SelectQuery<typeof ccxtTrades>,
  options: CcxtOptions,
) {
  yield* resolve(exchanges, query, "fetchTrades");
  const from = query.time.from ?? -Infinity;
  const to = query.time.to ?? Infinity;
  const count = query.count ?? Infinity;
  const budget = options.tradesHistoryPages ?? defaultHistoryPages;
  let pages = 0;
  const fetch = Effect.fn("Ccxt.fetchTradesPage")(function* (
    since: number | undefined,
  ) {
    pages += 1;
    const trades = yield* exchanges.use(query.exchange, (exchange) =>
      exchange.fetchTrades(query.symbol, since, tradesPageLimit),
    );
    return yield* tradeRows(trades, yield* Clock.currentTimeMillis);
  });
  // `collected` covers [start, to) completely, oldest first.
  let collected: TradeRow[] = [];
  let start = to;
  if (query.time.to === undefined) {
    // Every exchange serves its newest page, whatever it does with since.
    collected = yield* fetch(undefined);
    start = collected[0]?.time ?? (yield* Clock.currentTimeMillis);
  }
  // Aim each window at about one page: start from the newest page's span.
  const span =
    collected.length > 1
      ? collected[collected.length - 1]!.time - collected[0]!.time
      : 0;
  let window = span > 0 ? Math.max(1_000, span) : firstWindowMs;
  while (pages < budget && start > from && collected.length < count) {
    const since = Math.max(from, start - window);
    let cursor = since;
    let older: TradeRow[] = [];
    let complete = false;
    // Read [since, start) page by page; trades at a page edge repeat, so
    // later pages keep only trades not already taken.
    while (pages < budget) {
      const page = yield* fetch(cursor);
      const taken = new Set(older.map((row) => row.id));
      const inside = page.filter(
        (row) => row.time >= cursor && row.time < start && !taken.has(row.id),
      );
      older = [...older, ...inside];
      const last = page[page.length - 1]?.time;
      if (
        last === undefined ||
        last >= start ||
        page.length < tradesPageLimit
      ) {
        complete = true;
        break;
      }
      if (inside.length === 0) break;
      cursor = last;
    }
    // A half-read window would leave a hole before the covered span.
    if (!complete) break;
    if (older.length === 0) break;
    collected = [...older, ...collected];
    start = since;
    window = Math.min(
      day,
      Math.max(1_000, Math.round((window * tradesPageLimit) / older.length)),
    );
  }
  return frame(collected.slice(Math.max(0, collected.length - count)));
});

/** A watched market reports healthy this long after each update. */
const watchValidFor = "60 seconds";

/** Acquire a live trade subscription; trades buffer before consumption.
 * Listens to the activation's shared CCXT Pro trades watch
 * ({@link CcxtExchanges.watchTrades}), joined before the caller reads its
 * snapshot, so readers deduplicate against it by id. Overflow and
 * unrecovered failures end the stream with an error so the consumer
 * resynchronizes; closing the scope leaves the shared watch. Retirement
 * stops admission and drains accepted trades before normal completion.
 * @example const updates = yield* streamTrades(exchanges, {exchange: 'binance', symbol: 'BTC/USDT:USDT'}, retired, {});
 */
export const streamTrades = Effect.fn("Ccxt.streamTrades")(function* (
  exchanges: CcxtExchanges,
  query: StreamQuery<typeof ccxtTrades>,
  retired: Deferred.Deferred<void>,
  options: CcxtOptions,
): Effect.fn.Return<
  Stream.Stream<Frame, DatasetFailure>,
  DatasetFailure,
  Scope.Scope
> {
  yield* resolve(exchanges, query, "watchTrades");
  const checker = yield* Monitoring.check(
    `${query.exchange} ${query.symbol} trades`,
  );
  const queue = yield* Queue.make<Frame, DatasetFailure | Cause.Done>({
    capacity: options.bufferCapacity ?? 256,
  });
  yield* Effect.addFinalizer(() => Queue.shutdown(queue));
  let ending = false;
  const end = (failure: DatasetFailure) => {
    if (ending) return;
    ending = true;
    Queue.failCauseUnsafe(queue, Cause.fail(failure));
  };
  const offer = Effect.fn("Ccxt.offerTrades")(function* (
    trades: readonly Trade[],
  ) {
    if (ending) return;
    const rows = yield* tradeRows(trades, yield* Clock.currentTimeMillis);
    if (ending || rows.length === 0) return;
    if (!Queue.offerUnsafe(queue, frame(rows)))
      return yield* Effect.fail(
        new DatasetFailure(
          new DatasetReasons.StreamInterrupted({ kind: "overflow" }),
        ),
      );
  });
  yield* exchanges.watchTrades(
    {
      exchange: query.exchange,
      symbol: query.symbol,
      backfillLimit: tradesPageLimit,
    },
    {
      trades: (trades) =>
        Effect.gen(function* () {
          yield* offer(trades);
          yield* checker.report(
            { state: "healthy" },
            { validFor: watchValidFor },
          );
        }).pipe(Effect.catch((failure) => Effect.sync(() => end(failure)))),
      fail: end,
    },
  );
  yield* Deferred.await(retired).pipe(
    Effect.andThen(
      Effect.sync(() => {
        // Stop admission before ending the queue; accepted trades remain readable.
        ending = true;
        Queue.endUnsafe(queue);
      }),
    ),
    Effect.forkScoped,
  );
  return Stream.fromQueue(queue);
});
