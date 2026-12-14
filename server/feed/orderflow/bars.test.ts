// Purpose: Verify per-bar order-flow totals: coverage, early trades, live revisions and forward-only rows.
import { Effect, Schema, Stream } from "effect";
import { expect, it } from "vitest";
import { TradeColumns, type BarsSnapshot } from "@openchart/feed";
import { BarColumns } from "@openchart/market";
import { defineDataFrame } from "@openchart/timeseries";
import { FlowState, observeFlowBars } from "./bars";

const minute = 60_000;
const Bars = defineDataFrame({ ...BarColumns, final: Schema.Boolean });
const Trades = defineDataFrame(TradeColumns);

const bar = (time: number, final = false) => ({
  time,
  open: 1,
  high: 2,
  low: 0.5,
  close: 1.5,
  volume: 10,
  final,
});
const bars = (...rows: ReturnType<typeof bar>[]) =>
  Bars.create({ labels: {}, rows });
const snapshot = (...rows: ReturnType<typeof bar>[]): BarsSnapshot => ({
  range: { from: 0, to: 10 * minute },
  data: bars(...rows) as BarsSnapshot["data"],
  hasMoreBefore: false,
});
const trades = (...rows: [time: number, amount: number, side: string][]) =>
  Trades.create(
    {
      labels: {},
      rows: rows.map(([time, amount, side], index) => ({
        time,
        price: 100,
        amount,
        side,
        id: `${time}-${index}`,
      })),
    },
    { allowDuplicateTimes: true },
  );
const flow = (rows: readonly Record<string, unknown>[]) =>
  rows.map(({ time, buy_volume, sell_volume, delta, trades, max_buy }) => ({
    time,
    buy_volume,
    sell_volume,
    delta,
    trades,
    max_buy,
  }));

it("reports totals only for bars that open after the first trade", () => {
  const state = new FlowState(
    snapshot(bar(0, true), bar(minute, true), bar(2 * minute)),
    {
      to: 2 * minute + 30_000,
      data: trades(
        [30_000, 1, "buy"],
        [minute + 1, 2, "buy"],
        [minute + 2, 0.5, "sell"],
        [minute + 3, 4, "unknown"],
      ),
    },
    "1m",
  );
  expect(flow(state.rows)).toEqual([
    {
      time: 0,
      buy_volume: null,
      sell_volume: null,
      delta: null,
      trades: null,
      max_buy: null,
    },
    {
      time: minute,
      buy_volume: 2,
      sell_volume: 0.5,
      delta: 1.5,
      trades: 3,
      max_buy: 2,
    },
    {
      time: 2 * minute,
      buy_volume: 0,
      sell_volume: 0,
      delta: 0,
      trades: 0,
      max_buy: 0,
    },
  ]);
  expect([...state.frame()].map(({ close, final }) => [close, final])).toEqual([
    [1.5, true],
    [1.5, true],
    [1.5, false],
  ]);
});

it("revises the newest bar at most once per tick and holds early trades for the next bar", () => {
  const state = new FlowState(
    snapshot(bar(0)),
    { to: 1, data: trades() },
    "1m",
  );
  // The bar open at the snapshot was only partly seen: na.
  expect(state.rows[0]!.delta).toBeNull();
  expect(state.next({ _tag: "bars", frame: bars(bar(minute)) })).toHaveLength(
    1,
  );
  expect(
    state.next({
      _tag: "trades",
      frame: trades([minute + 5, 3, "buy"], [2 * minute + 1, 1, "sell"]),
    }),
  ).toEqual([]);
  expect(flow(state.next({ _tag: "tick" }))).toEqual([
    {
      time: minute,
      buy_volume: 3,
      sell_volume: 0,
      delta: 3,
      trades: 1,
      max_buy: 3,
    },
  ]);
  expect(state.next({ _tag: "tick" })).toEqual([]);
  expect(
    flow(state.next({ _tag: "bars", frame: bars(bar(2 * minute)) })),
  ).toEqual([
    {
      time: 2 * minute,
      buy_volume: 0,
      sell_volume: 1,
      delta: -1,
      trades: 1,
      max_buy: 0,
    },
  ]);
});

it("drops trades for closed bars and turns na once trades end", () => {
  const state = new FlowState(
    snapshot(bar(0)),
    { to: 1, data: trades() },
    "1m",
  );
  state.next({ _tag: "bars", frame: bars(bar(minute)) });
  state.next({ _tag: "bars", frame: bars(bar(minute, true)) });
  state.next({ _tag: "trades", frame: trades([minute + 5, 3, "buy"]) });
  expect(state.next({ _tag: "tick" })).toEqual([]);
  state.next({ _tag: "bars", frame: bars(bar(2 * minute)) });
  const [ended] = state.next({ _tag: "tradesEnded" });
  expect(ended).toMatchObject({ time: 2 * minute, delta: null });
  const [later] = state.next({ _tag: "bars", frame: bars(bar(3 * minute)) });
  expect(later).toMatchObject({ time: 3 * minute, delta: null });
});

it("keeps bars with na order flow when the listing has no trades", async () => {
  const session = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { snapshot: result, updates } = yield* observeFlowBars(
          {
            provider: "ccxt",
            listing: {
              symbol: "BTC/USDT",
              name: "Bitcoin",
              class: "crypto",
              venue: "binance",
              currency: "USDT",
            },
            resolution: "1m",
            session: "24h",
            adjustment: "raw",
            from: 0,
            to: 10 * minute,
            countBack: 10,
          } as never,
          () =>
            Effect.succeed({
              snapshot: snapshot(bar(0, true), bar(minute, true)),
            }),
          () => undefined,
        );
        return { rows: [...result.data] as Record<string, unknown>[], updates };
      }),
    ),
  );
  expect(session.updates).toBeUndefined();
  expect(session.rows.map(({ close, delta }) => [close, delta])).toEqual([
    [1.5, null],
    [1.5, null],
  ]);
});

it("streams bar rows with totals and stops when bars end", async () => {
  const rows = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { updates } = yield* observeFlowBars(
          {
            provider: "ccxt",
            listing: {
              symbol: "BTC/USDT",
              name: "Bitcoin",
              class: "crypto",
              venue: "binance",
              currency: "USDT",
            },
            resolution: "1m",
            session: "24h",
            adjustment: "raw",
            from: 0,
            to: "now",
            countBack: 10,
          } as never,
          () =>
            Effect.succeed({
              snapshot: snapshot(bar(0)),
              updates: Stream.make(bars(bar(minute)) as BarsSnapshot["data"]),
            }),
          () =>
            Effect.succeed({
              snapshot: { to: 1, data: trades() },
              updates: Stream.never,
            }),
        );
        return yield* Stream.runCollect(updates!);
      }),
    ),
  );
  expect(rows.flatMap((frame) => [...frame])).toMatchObject([
    { time: minute, delta: 0, trades: 0 },
  ]);
});
