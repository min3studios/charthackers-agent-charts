// Purpose: Verify finite order-flow reads: permission, trade rows with totals, book snapshots and source release.

import { TradeColumns } from "@openchart/feed";
import * as Tool from "@openchart/server/agent/tool/tool";
import type { IOrderFlowFeedService } from "@openchart/server/feed/orderflow/service";
import { Feed } from "@openchart/server/feed/service";
import { defineDataFrame } from "@openchart/timeseries";
import { Effect } from "effect";
import { expect, test, vi } from "vitest";
import { OrderFlowDataTool } from "./orderflow-data";

const context: Tool.Context = {
  rootRunID: "agr_orderflow_data",
  sessionID: "session",
  messageID: "message",
  callID: "call",
  agent: "analyst",
  messages: [],
  metadata: () => Effect.die("Unexpected progress"),
  ask: () => Effect.void,
};
const identity = {
  provider: "ccxt",
  listing: { symbol: "BTC/USDT:USDT", venue: "binance", currency: "USDT" },
};
const Trades = defineDataFrame(TradeColumns);
const trades = Trades.create(
  {
    labels: {},
    rows: [
      { time: 10, price: 100, amount: 0.5, side: "buy", id: "1" },
      { time: 10, price: 99, amount: 0.2, side: "sell", id: "2" },
      { time: 12, price: 101, amount: 1, side: "unknown", id: "3" },
    ],
  },
  { allowDuplicateTimes: true },
);

function fixture(orderFlow: Partial<IOrderFlowFeedService>) {
  return {
    get: () =>
      Effect.succeed({
        orderFlow: {
          getCapabilities: () => Effect.die("Unexpected capabilities"),
          trades: () => Effect.die("Unexpected trades"),
          book: () => Effect.die("Unexpected book"),
          bars: () => Effect.die("Unexpected bars"),
          ...orderFlow,
        },
      }),
    getVersion: () => Effect.die("No version precondition"),
  } as unknown as Feed["Service"];
}

test("returns recent trades with totals after permission and releases the source", async () => {
  const closed = vi.fn();
  const ask = vi.fn<Tool.Context["ask"]>(() => Effect.void);
  const observe = vi.fn<IOrderFlowFeedService["trades"]>(() =>
    Effect.acquireRelease(
      Effect.succeed({ snapshot: { to: 20, data: trades } }),
      () => Effect.sync(() => closed()),
    ),
  );
  const request = { operation: "trades", ...identity, limit: 3 } as const;
  const output = await Effect.runPromise(
    Effect.gen(function* () {
      const tool = yield* Tool.init(yield* OrderFlowDataTool);
      return (yield* tool.execute({ request }, { ...context, ask })).output;
    }).pipe(Effect.provideService(Feed, fixture({ trades: observe }))),
  );
  expect(output).toEqual({
    type: "json",
    value: {
      ...identity,
      coveredFrom: 10,
      to: 20,
      columns: ["time", "price", "amount", "side"],
      trades: [
        [10, 100, 0.5, "buy"],
        [10, 99, 0.2, "sell"],
        [12, 101, 1, "unknown"],
      ],
      totals: { count: 3, buyVolume: 0.5, sellVolume: 0.2, delta: 0.3 },
    },
  });
  expect(observe.mock.calls[0]![0]).toMatchObject({ ...identity, limit: 3 });
  expect(closed).toHaveBeenCalledOnce();
  expect(ask).toHaveBeenCalledWith(
    expect.objectContaining({
      permission: "orderflow_data",
      patterns: ["ccxt:BTC/USDT:USDT"],
    }),
  );
});

test("returns one order-book snapshot without following it", async () => {
  const book = vi.fn<IOrderFlowFeedService["book"]>(() =>
    Effect.succeed({
      snapshot: { time: 5, bids: [[99, 1]], asks: [[101, 2]] },
    }),
  );
  const request = { operation: "book", ...identity, depth: 1 } as const;
  const output = await Effect.runPromise(
    Effect.gen(function* () {
      const tool = yield* Tool.init(yield* OrderFlowDataTool);
      return (yield* tool.execute({ request }, context)).output;
    }).pipe(Effect.provideService(Feed, fixture({ book }))),
  );
  expect(output).toEqual({
    type: "json",
    value: { ...identity, time: 5, bids: [[99, 1]], asks: [[101, 2]] },
  });
  expect(book).toHaveBeenCalledWith({ ...identity, depth: 1, live: false });
});
