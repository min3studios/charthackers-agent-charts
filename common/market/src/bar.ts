// Purpose: Name the columns every Bars source supplies, so consumers never rely on provider-specific names.
import { Schema } from "effect";

/**
 * The columns every Bars source supplies beside `time`. Sources may keep native
 * columns next to them. A cell may be missing (for example, no volume for an
 * index), but the column itself is required.
 */
export const BarColumns = {
  open: Schema.Finite,
  high: Schema.Finite,
  low: Schema.Finite,
  close: Schema.Finite,
  volume: Schema.Finite,
} as const;
export type BarColumns = typeof BarColumns;

/** One canonical bar column name. */
export type BarColumn = keyof BarColumns;

/**
 * Per-bar order-flow columns computed from public trades. `side` is the
 * taker's: buy volume lifted asks, sell volume hit bids. A bar's cells are
 * missing (na) unless trades cover the whole bar, so a partial bar is never
 * reported; exchanges keep little trade history, so most history is na and
 * values build from when a chart opens.
 *
 * - `buy_volume`, `sell_volume`: taker buy and sell amounts in base units.
 * - `delta`: `buy_volume - sell_volume`.
 * - `trades`: trade count, including trades without a side.
 * - `max_buy`, `max_sell`: the largest single taker buy or sell.
 *
 * @example const columns = Object.keys(OrderFlowColumns); // ["buy_volume", ...]
 */
export const OrderFlowColumns = {
  buy_volume: Schema.Finite,
  sell_volume: Schema.Finite,
  delta: Schema.Finite,
  trades: Schema.Finite,
  max_buy: Schema.Finite,
  max_sell: Schema.Finite,
} as const;
export type OrderFlowColumns = typeof OrderFlowColumns;

/** One order-flow column name. */
export type OrderFlowColumn = keyof OrderFlowColumns;
