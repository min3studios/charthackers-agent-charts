// Purpose: Own order-flow requests, snapshots and channel envelopes: trades and order books.

import { Schema } from "effect";
import { ProviderListing } from "@openchart/market";
import {
  dataFrameCodec,
  hasColumns,
  type DataFrame,
} from "@openchart/timeseries";

const strict = { parseOptions: { onExcessProperty: "error" } } as const;
const Ms = Schema.Int;

/** Most trades one snapshot may hold. */
export const maxTradesLimit = 5000;
/** Most levels per side one order-book request may ask for. */
export const maxBookDepth = 100;

/**
 * Read one listing's recent public trades, optionally followed by live trades.
 *
 * - `provider`/`listing`: as for Bars; never falls back to another provider.
 * - `from`: optional inclusive start in Unix milliseconds. History reaches
 *   back towards it as far as the source can; many exchanges keep only their
 *   most recent trades, so the snapshot's first trade marks real coverage.
 * - `to`: exclusive end in Unix milliseconds, or `"now"` to continue with
 *   live trades after the snapshot.
 * - `limit`: most trades in the snapshot (the newest ones), up to 5000.
 *
 * @example
 * const request: TradesRequest = { provider, listing, to: "now", limit: 1000 };
 */
export const TradesRequest = Schema.Struct({
  ...ProviderListing.fields,
  from: Schema.optionalKey(Ms),
  to: Schema.Union([Ms, Schema.Literal("now")]),
  limit: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(maxTradesLimit),
    ),
  ),
}).annotate(strict);
export type TradesRequest = typeof TradesRequest.Type;

/** The trade columns every source supplies. */
export const TradeColumns = {
  price: Schema.Finite,
  amount: Schema.Finite,
  side: Schema.String,
  id: Schema.String,
} as const;
export type TradeColumns = typeof TradeColumns;

/**
 * Public trades in time order. Distinct trades may share a millisecond, so
 * times never decrease but may repeat. `side` is the taker's side: `buy`
 * lifted an ask, `sell` hit a bid, `unknown` when the source omits it.
 * `amount` is in base units.
 */
export const TradesFrame = dataFrameCodec
  .pipe(
    Schema.refine(
      (frame): frame is DataFrame<TradeColumns> =>
        hasColumns(frame, TradeColumns),
      { message: "Trades must include price, amount, side and id columns" },
    ),
  )
  .check(
    Schema.makeFilter(
      (frame) => {
        let previous = -Infinity;
        for (const { time } of frame) {
          if (time < previous) return false;
          previous = time;
        }
        return true;
      },
      { message: "Trade times must not decrease" },
    ),
  );
export type TradesFrame = typeof TradesFrame.Type;

/** Recent trades up to the server-chosen cutoff `to`. Coverage is complete
 * from the first trade's time to `to`; earlier trades were not available.
 */
export const TradesSnapshot = Schema.Struct({
  to: Ms,
  data: TradesFrame,
});
export type TradesSnapshot = typeof TradesSnapshot.Type;

/**
 * Follow one listing's order book: its best `depth` levels per side.
 * With `live: false` the answer is one snapshot; with `live: true` snapshots
 * keep arriving, a few per second at most, each the whole top of the book.
 *
 * @example
 * const request: OrderBookRequest = { provider, listing, depth: 50, live: true };
 */
export const OrderBookRequest = Schema.Struct({
  ...ProviderListing.fields,
  depth: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(maxBookDepth),
  ),
  live: Schema.Boolean,
}).annotate(strict);
export type OrderBookRequest = typeof OrderBookRequest.Type;

/** One price level: [price, amount in base units]. */
export const BookLevel = Schema.Tuple([Schema.Finite, Schema.Finite]);
export type BookLevel = typeof BookLevel.Type;

/** The top of one order book: bids best (highest) first, asks best (lowest) first. */
export const OrderBook = Schema.Struct({
  /** Source time of the book, or when it was observed if the source has none. */
  time: Ms,
  bids: Schema.Array(BookLevel),
  asks: Schema.Array(BookLevel),
});
export type OrderBook = typeof OrderBook.Type;

/** What order-flow data a listing's source serves. */
export const OrderFlowCapabilities = Schema.Struct({
  trades: Schema.Boolean,
  orderBook: Schema.Boolean,
});
export type OrderFlowCapabilities = typeof OrderFlowCapabilities.Type;

/** Order-flow operations always use Hose. */
export const OrderFlowChannelRequest = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("orderflow.trades"),
    request: TradesRequest,
  }).annotate(strict),
  Schema.Struct({
    type: Schema.Literal("orderflow.book"),
    request: OrderBookRequest,
  }).annotate(strict),
  Schema.Struct({
    type: Schema.Literal("orderflow.capabilities"),
    request: ProviderListing,
  }).annotate(strict),
]);
export type OrderFlowChannelRequest = typeof OrderFlowChannelRequest.Type;

/** One snapshot precedes every batch of new trades on the same channel. */
export const TradesMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), snapshot: TradesSnapshot }),
  Schema.Struct({ type: Schema.Literal("trades"), data: TradesFrame }),
]);
export type TradesMessage = typeof TradesMessage.Type;

/** Every book message replaces the previous one. */
export const OrderBookMessage = Schema.Struct({
  type: Schema.Literal("book"),
  book: OrderBook,
});
export type OrderBookMessage = typeof OrderBookMessage.Type;
