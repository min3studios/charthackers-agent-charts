// Purpose: Describe CCXT unified order books without provider I/O or Feed semantics.

import { Schema } from "effect";
import { defineDataset, k, Layout } from "@openchart/server/data/dataset";
import { CcxtExchangeId } from "./markets";

/** One price level: price and resting amount in base units. */
export const CcxtBookLevel = Schema.Tuple([
  Schema.Finite.check(Schema.isGreaterThan(0)),
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
]);

/** The most levels one book row carries per side. */
export const maxBookDepth = 100;

/** Provider-native order-book snapshot: best levels first on each side. */
export const ccxtOrderBookRow = Schema.Struct({
  /** Exchange time of the book, or the observation time when it reports none. */
  time: Schema.Finite.check(Schema.isInt()),
  bids: Schema.Array(CcxtBookLevel),
  asks: Schema.Array(CcxtBookLevel),
  asOf: Schema.Finite.check(Schema.isInt()),
});

/**
 * The top `depth` levels of one CCXT unified market's order book on one
 * exchange. Select reads one REST snapshot; stream follows the exchange's
 * maintained book, sampled so readers get at most a few snapshots per second.
 * Exchanges keep no order-book history.
 * @example const query = {exchange: 'binance', symbol: 'BTC/USDT:USDT', depth: 50};
 */
export const ccxtOrderBook = defineDataset({
  name: "ccxt.orderBook",
  keys: Schema.Struct({
    exchange: k.eq(CcxtExchangeId),
    symbol: k.eq(Schema.NonEmptyString),
    depth: k.eq(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(1),
        Schema.isLessThanOrEqualTo(maxBookDepth),
      ),
    ),
  }),
  schema: ccxtOrderBookRow,
  layout: Layout.Row,
  access: { select: true, stream: true },
});
