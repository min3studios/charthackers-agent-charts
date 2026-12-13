// Purpose: Describe CCXT unified OHLCV candles without provider I/O or Feed semantics.

import { Schema } from "effect";
import { defineDataset, k, Layout } from "@openchart/server/data/dataset";
import { CcxtExchangeId } from "./markets";

/** CCXT unified timeframe names this Provider serves; uppercase M is a calendar month. */
export const CcxtTimeframe = Schema.Literals([
  "1s",
  "1m",
  "5m",
  "15m",
  "30m",
  "1h",
  "4h",
  "1d",
  "1w",
  "1M",
]);
export type CcxtTimeframe = typeof CcxtTimeframe.Type;

/** Provider-native observation schema. */
export const ccxtBarsRow = Schema.Struct({
  time: Schema.Finite.check(Schema.isInt()),
  open: Schema.Finite,
  high: Schema.Finite,
  low: Schema.Finite,
  close: Schema.Finite,
  volume: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  final: Schema.Boolean,
  asOf: Schema.Finite.check(Schema.isInt()),
});

/**
 * Unadjusted OHLCV for one CCXT unified market on one exchange. Time bounds
 * are inclusive/exclusive UTC milliseconds; `volume` is in base units as the
 * exchange reports it. `final` says the bucket had closed when observed and
 * `asOf` is the local observation time, which orders REST and stream reads.
 * @example const query = {exchange: 'kraken', symbol: 'BTC/USD', timeframe: '1h', time: {}, count: 500};
 */
export const ccxtBars = defineDataset({
  name: "ccxt.bars",
  keys: Schema.Struct({
    exchange: k.eq(CcxtExchangeId),
    symbol: k.eq(Schema.NonEmptyString),
    timeframe: k.eq(CcxtTimeframe),
    time: k.range(Schema.Finite.check(Schema.isInt())),
  }),
  schema: ccxtBarsRow,
  layout: Layout.Timeseries,
  access: { select: true, stream: true },
});
