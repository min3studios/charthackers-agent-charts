// Purpose: Describe CCXT unified public trades without provider I/O or Feed semantics.

import { Schema } from "effect";
import { defineDataset, k, Layout } from "@openchart/server/data/dataset";
import { CcxtExchangeId } from "./markets";

/** Provider-native trade schema. Trades may share a millisecond, so frames
 * of this Dataset allow duplicate times.
 */
export const ccxtTradesRow = Schema.Struct({
  time: Schema.Finite.check(Schema.isInt()),
  price: Schema.Finite.check(Schema.isGreaterThan(0)),
  amount: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  /** The taker's side: `buy` lifted an ask, `sell` hit a bid; `unknown` when the exchange omits it. */
  side: Schema.String,
  /** The exchange's trade id, or a content key when it reports none. */
  id: Schema.String,
  asOf: Schema.Finite.check(Schema.isInt()),
});

/**
 * Public trades for one CCXT unified market on one exchange, in exchange
 * order. `amount` is in base units as the exchange reports it; `asOf` is the
 * local observation time. History depth varies by exchange: some page back by
 * time, others return only their most recent trades.
 * @example const query = {exchange: 'binance', symbol: 'BTC/USDT:USDT', time: {from: Date.now() - 60_000}, count: 1000};
 */
export const ccxtTrades = defineDataset({
  name: "ccxt.trades",
  keys: Schema.Struct({
    exchange: k.eq(CcxtExchangeId),
    symbol: k.eq(Schema.NonEmptyString),
    time: k.range(Schema.Finite.check(Schema.isInt())),
  }),
  schema: ccxtTradesRow,
  layout: Layout.Timeseries,
  access: { select: true, stream: true },
});
