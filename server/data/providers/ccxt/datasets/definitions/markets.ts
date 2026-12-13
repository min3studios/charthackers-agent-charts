// Purpose: Describe searchable CCXT unified markets across the configured exchanges.

import { Schema } from "effect";
import { defineDataset, k, Layout } from "@openchart/server/data/dataset";

/** A CCXT exchange id such as `binance` or `kraken`; lowercase and stable across releases. */
export const CcxtExchangeId = Schema.NonEmptyString.check(
  Schema.isPattern(/^[a-z0-9]+$/),
);

/** CCXT market types this Provider lists; options and prediction markets are excluded. */
export const CcxtMarketType = Schema.Literals(["spot", "swap", "future"]);
export type CcxtMarketType = typeof CcxtMarketType.Type;

/** Provider-native observation schema: one unified market on one exchange. */
export const ccxtMarketsRow = Schema.Struct({
  exchange: CcxtExchangeId,
  symbol: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
  base: Schema.NonEmptyString,
  quote: Schema.NonEmptyString,
  settle: Schema.optionalKey(Schema.NonEmptyString),
  type: CcxtMarketType,
  /** Expiry of a dated future in UTC milliseconds. */
  expiry: Schema.optionalKey(Schema.Finite.check(Schema.isInt())),
});

/**
 * Active CCXT unified markets keyed by exchange. `symbol` is the unified
 * symbol (`BTC/USDT`, `BTC/USDT:USDT`); `id` is the exchange-native id. Rows
 * are never merged across exchanges.
 * @example const query = {exchange: 'kraken'};
 */
export const ccxtMarkets = defineDataset({
  name: "ccxt.markets",
  keys: Schema.Struct({
    exchange: k.eq(Schema.optionalKey(CcxtExchangeId)),
  }),
  schema: ccxtMarketsRow,
  layout: Layout.Row,
  access: { search: true, select: true },
});
