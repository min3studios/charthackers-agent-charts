// Purpose: Compose bars with per-bar order-flow totals from public trades, never reporting a bar trades do not fully cover.
import { Effect, Schema, Stream, type Scope } from "effect";
import {
  resolutionMs,
  type BarsRequest,
  type BarsSnapshot,
  type FeedError,
  type TradesRequest,
} from "@openchart/feed";
import { BarColumns, OrderFlowColumns } from "@openchart/market";
import {
  defineDataFrame,
  type DataFrame,
  type DataFrameRow,
} from "@openchart/timeseries";
import type { TradesSession } from "./service";

/** Bars as the bars service observes them. */
export interface BarsSession {
  readonly snapshot: BarsSnapshot;
  readonly updates?: Stream.Stream<BarsSnapshot["data"], FeedError>;
}

/** Observe bars in the caller's Scope; supplied by Feed composition. */
export type ObserveBars = (
  request: BarsRequest,
) => Effect.Effect<BarsSession, FeedError, Scope.Scope>;

/** Observe trades in the caller's Scope, or `undefined` when the listing has none. */
export type ObserveTrades = (
  request: TradesRequest,
) => Effect.Effect<TradesSession, FeedError, Scope.Scope> | undefined;

/**
 * Most trades one order-flow snapshot reads. Exchange history is shallow and
 * rate-limited (a Binance page of 500 trades takes about 1.5 s and covers
 * about two minutes of a busy perpetual), so history beyond this is na.
 */
export const flowTradesLimit = 2000;
/** Least time between live order-flow revisions of the newest bar. */
export const flowIntervalMs = 250;
/** Most early trades held for a bar the bars stream has not opened yet. */
const pendingLimit = 20_000;

/** Bars with order-flow columns; `final` keeps the bars source's flag. */
export const FlowBars = defineDataFrame({
  ...BarColumns,
  ...OrderFlowColumns,
  final: Schema.Boolean,
});

interface Totals {
  buy: number;
  sell: number;
  trades: number;
  maxBuy: number;
  maxSell: number;
}

const zero = (): Totals => ({
  buy: 0,
  sell: 0,
  trades: 0,
  maxBuy: 0,
  maxSell: 0,
});

interface Trade {
  readonly time: number;
  readonly amount: number;
  readonly side: string | null;
}

function add(totals: Totals, { amount, side }: Trade) {
  totals.trades += 1;
  if (side === "buy") {
    totals.buy += amount;
    totals.maxBuy = Math.max(totals.maxBuy, amount);
  } else if (side === "sell") {
    totals.sell += amount;
    totals.maxSell = Math.max(totals.maxSell, amount);
  }
}

function tradesOf(frame: DataFrame): Trade[] {
  const trades: Trade[] = [];
  for (const row of frame)
    if (typeof row.amount === "number")
      trades.push({
        time: row.time,
        amount: row.amount,
        side: typeof row.side === "string" ? row.side : null,
      });
  return trades;
}

// One output row: the bar's own columns plus its totals, or na without them.
function flowRow(bar: DataFrameRow, totals: Totals | undefined) {
  const cell = (name: string) =>
    typeof bar[name] === "number" ? (bar[name] as number) : null;
  return {
    time: bar.time,
    open: cell("open"),
    high: cell("high"),
    low: cell("low"),
    close: cell("close"),
    volume: cell("volume"),
    buy_volume: totals ? totals.buy : null,
    sell_volume: totals ? totals.sell : null,
    delta: totals ? totals.buy - totals.sell : null,
    trades: totals ? totals.trades : null,
    max_buy: totals ? totals.maxBuy : null,
    max_sell: totals ? totals.maxSell : null,
    final: typeof bar.final === "boolean" ? bar.final : null,
  };
}

/** One input to {@link FlowState.next}. */
export type FlowEvent =
  | { readonly _tag: "bars"; readonly frame: DataFrame }
  | { readonly _tag: "trades"; readonly frame: DataFrame }
  | { readonly _tag: "tradesEnded" }
  | { readonly _tag: "tick" };

/**
 * Per-bar totals over one bars snapshot and its updates. A bar has totals
 * only when it opens after `coverage`, the first trade the trades snapshot
 * holds (trades are complete from there on); earlier bars are na. Trades
 * after the newest bar wait for the bar that holds them. Rows only move
 * forward: a trade for a closed bar is dropped, and once trades end the
 * newest bar and every later one become na.
 */
export class FlowState {
  private coverage: number;
  private current:
    { bar: DataFrameRow; totals: Totals | undefined } | undefined;
  private pending: Trade[] = [];
  private dirty = false;
  private readonly span: number;
  private readonly labels: DataFrame["labels"];

  constructor(
    snapshot: BarsSnapshot,
    trades: { readonly to: number; readonly data: DataFrame } | undefined,
    resolution: BarsRequest["resolution"],
  ) {
    this.span = resolutionMs[resolution];
    this.labels = snapshot.data.labels;
    const bars = [...snapshot.data];
    const list = trades ? tradesOf(trades.data) : [];
    this.coverage = trades ? (list[0]?.time ?? trades.to) : Infinity;
    const totals = bars.map((bar) => (this.covers(bar) ? zero() : undefined));
    for (const trade of list) {
      const index = lastAtOrBefore(bars, trade.time);
      if (index === bars.length - 1 && this.after(bars[index], trade.time))
        this.hold(trade);
      else if (index >= 0 && !this.after(bars[index], trade.time)) {
        const own = totals[index];
        if (own) add(own, trade);
      }
    }
    this.rows = bars.map((bar, index) => flowRow(bar, totals[index]));
    const last = bars.length - 1;
    if (last >= 0) this.current = { bar: bars[last]!, totals: totals[last] };
  }

  /** The snapshot's rows with their totals. */
  readonly rows: ReturnType<typeof flowRow>[];

  /** The snapshot as a frame. */
  frame(rows = this.rows): DataFrame {
    return FlowBars.create({ labels: this.labels, rows });
  }

  private covers(bar: DataFrameRow) {
    return bar.time > this.coverage;
  }

  // Whether `time` falls after the bar that opens at `bar.time`.
  private after(bar: DataFrameRow | undefined, time: number) {
    return bar === undefined || time >= bar.time + this.span;
  }

  private hold(trade: Trade) {
    this.pending.push(trade);
    if (this.pending.length > pendingLimit) {
      // Dropping trades would understate a bar, so its bar becomes na.
      const dropped = this.pending.shift()!;
      this.coverage = Math.max(this.coverage, dropped.time);
    }
  }

  private emit() {
    this.dirty = false;
    return [flowRow(this.current!.bar, this.current!.totals)];
  }

  private open() {
    return this.current !== undefined && this.current.bar.final !== true;
  }

  /** Apply one event; return the rows to publish, oldest first. */
  next(event: FlowEvent): ReturnType<typeof flowRow>[] {
    switch (event._tag) {
      case "tick":
        return this.dirty && this.open() ? this.emit() : [];
      case "tradesEnded":
        this.coverage = Infinity;
        this.pending = [];
        if (!this.current?.totals) return [];
        this.current.totals = undefined;
        return this.open() ? this.emit() : [];
      case "trades":
        for (const trade of tradesOf(event.frame)) {
          const current = this.current;
          if (this.after(current?.bar, trade.time)) this.hold(trade);
          else if (
            current &&
            trade.time >= current.bar.time &&
            current.totals &&
            this.open()
          ) {
            add(current.totals, trade);
            this.dirty = true;
          }
        }
        return [];
      case "bars": {
        const out: ReturnType<typeof flowRow>[] = [];
        for (const bar of event.frame) {
          const current = this.current;
          if (current && bar.time === current.bar.time) {
            current.bar = bar;
            out.push(...this.emit());
            continue;
          }
          if (current && bar.time < current.bar.time) continue;
          // A later bar: early trades before it belong to the bar it closes.
          const before = this.pending.filter((trade) => trade.time < bar.time);
          if (current?.totals && this.open() && before.length > 0) {
            for (const trade of before) add(current.totals, trade);
            out.push(...this.emit());
          }
          const totals = this.covers(bar) ? zero() : undefined;
          const rest: Trade[] = [];
          for (const trade of this.pending)
            if (trade.time < bar.time) continue;
            else if (trade.time < bar.time + this.span) {
              if (totals) add(totals, trade);
            } else rest.push(trade);
          this.pending = rest;
          this.current = { bar, totals };
          out.push(...this.emit());
        }
        return out;
      }
    }
  }
}

// The last index whose bar opens at or before `time`, or -1.
function lastAtOrBefore(bars: readonly DataFrameRow[], time: number) {
  let low = 0;
  let high = bars.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (bars[middle]!.time <= time) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

/**
 * Observe bars with order-flow columns ({@link OrderFlowColumns}) in the
 * caller's Scope: the bars snapshot, then up to {@link flowTradesLimit}
 * recent trades from the bars' start, totalled per bar. Bars before the
 * first trade, and every bar of a listing without trades, have na order
 * flow. For `to: "now"`, updates carry the bars source's rows with their
 * totals and, at most every {@link flowIntervalMs}, the newest bar revised
 * with new trades. A trades failure fails the stream; the trades source
 * ending makes later bars na. Closing the Scope stops both sources.
 * @example const { snapshot, updates } = yield* observeFlowBars(request, bars.observe, trades);
 */
export const observeFlowBars = Effect.fn("Feed.observeFlowBars")(function* (
  request: BarsRequest,
  observeBars: ObserveBars,
  observeTrades: ObserveTrades,
) {
  const bars = yield* observeBars(request);
  const opened = observeTrades({
    provider: request.provider,
    listing: request.listing,
    from: bars.snapshot.range.from,
    to: request.to === "now" ? "now" : bars.snapshot.range.to,
    limit: flowTradesLimit,
  });
  const trades = opened ? yield* opened : undefined;
  const state = new FlowState(
    bars.snapshot,
    trades?.snapshot,
    request.resolution,
  );
  const snapshot: BarsSnapshot = {
    ...bars.snapshot,
    data: state.frame() as BarsSnapshot["data"],
  };
  if (!bars.updates) return { snapshot };
  const tradeEvents: Stream.Stream<FlowEvent, FeedError> = trades?.updates
    ? trades.updates.pipe(
        Stream.map((frame): FlowEvent => ({ _tag: "trades", frame })),
        Stream.concat(Stream.succeed<FlowEvent>({ _tag: "tradesEnded" })),
      )
    : Stream.empty;
  const events = Stream.merge(
    Stream.merge(
      bars.updates.pipe(
        Stream.map((frame): FlowEvent => ({ _tag: "bars", frame })),
      ),
      tradeEvents,
      { haltStrategy: "left" },
    ),
    Stream.tick(`${flowIntervalMs} millis`).pipe(
      Stream.map((): FlowEvent => ({ _tag: "tick" })),
    ),
    { haltStrategy: "left" },
  );
  const updates = events.pipe(
    Stream.map((event) => state.next(event)),
    Stream.filter((rows) => rows.length > 0),
    Stream.map((rows) => state.frame(rows) as BarsSnapshot["data"]),
  );
  return { snapshot, updates };
});
