// Purpose: Verify trade buffering, trimming and order-book following through the public hooks.
// @vitest-environment jsdom
import {
  OrderBookRequest,
  TradeColumns,
  TradesRequest,
  type OrderBook,
  type TradesMessage,
} from "@openchart/feed";
import { defineDataFrame } from "@openchart/timeseries";
import { act, renderHook } from "@testing-library/react";
import { Schema } from "effect";
import type { ReactNode } from "react";
import { Observable, type Subscriber } from "rxjs";
import { expect, it, vi } from "vitest";

import { FeedReactContext, type FeedClient } from "@openchart/app/feed";
import { useOrderBook, useTrades } from "@openchart/app/hooks/use-order-flow";

const listing = {
  provider: "ccxt",
  listing: {
    symbol: "BTC/USDT:USDT",
    name: "Bitcoin",
    class: "crypto",
    venue: "binance",
    currency: "USDT",
  },
};
const tradesRequest = Schema.decodeUnknownSync(TradesRequest)({
  ...listing,
  to: "now",
});
const bookRequest = Schema.decodeUnknownSync(OrderBookRequest)({
  ...listing,
  depth: 2,
  live: true,
});
const Trades = defineDataFrame({ ...TradeColumns, asOf: Schema.Finite });
const trades = (...times: number[]) =>
  Trades.create(
    {
      labels: {},
      rows: times.map((time, index) => ({
        time,
        price: 100 + index,
        amount: 1,
        side: index % 2 ? "sell" : "buy",
        id: `${time}-${index}`,
        asOf: time,
      })),
    },
    { allowDuplicateTimes: true },
  );

/** Publish a trades message and let the throttle's trailing timer fire. */
async function send(sink: Subscriber<TradesMessage>, message: TradesMessage) {
  await act(async () => {
    sink.next(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

function setup() {
  const tradeSinks: Subscriber<TradesMessage>[] = [];
  const bookSinks: Subscriber<OrderBook>[] = [];
  const client: FeedClient = {
    close: vi.fn(),
    bars: { observe: vi.fn(), getCapabilities: vi.fn() },
    symbology: { index: vi.fn(), indexStatus: vi.fn(), search: vi.fn() },
    series: { select: vi.fn() },
    orderFlow: {
      trades: vi.fn(
        () =>
          new Observable<TradesMessage>((sink) => void tradeSinks.push(sink)),
      ),
      book: vi.fn(
        () => new Observable<OrderBook>((sink) => void bookSinks.push(sink)),
      ),
      getCapabilities: vi.fn(),
    },
    calendar: { getCalendar: vi.fn() },
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <FeedReactContext.Provider value={client}>
      {children}
    </FeedReactContext.Provider>
  );
  return { client, tradeSinks, bookSinks, wrapper };
}

it("stays idle without a request", () => {
  const { client, wrapper } = setup();
  const { result } = renderHook(() => useTrades(undefined), { wrapper });
  expect(result.current.status).toBe("idle");
  expect(client.orderFlow.trades).not.toHaveBeenCalled();
});

it("appends live trades after the snapshot and trims to keep", async () => {
  const { tradeSinks, wrapper } = setup();
  const { result } = renderHook(
    () => useTrades(tradesRequest, { keep: 3, throttleMs: 0 }),
    { wrapper },
  );
  expect(result.current.status).toBe("loading");
  await send(tradeSinks[0]!, {
    type: "snapshot",
    snapshot: { to: 20, data: trades(10, 10) },
  });
  expect(result.current.status).toBe("ready");
  expect(result.current.coveredFrom).toBe(10);
  expect(result.current.trades.map((trade) => trade.side)).toEqual([
    "buy",
    "sell",
  ]);
  await send(tradeSinks[0]!, { type: "trades", data: trades(30, 31) });
  expect(result.current.trades.map((trade) => trade.time)).toEqual([
    10, 30, 31,
  ]);
  expect(result.current.coveredFrom).toBe(10);
  await send(tradeSinks[0]!, { type: "trades", data: trades(40) });
  expect(result.current.trades.map((trade) => trade.time)).toEqual([
    30, 31, 40,
  ]);
  expect(result.current.coveredFrom).toBe(30);
});

it("follows the newest book and closes on unmount", () => {
  const { bookSinks, wrapper } = setup();
  const { result, unmount } = renderHook(() => useOrderBook(bookRequest), {
    wrapper,
  });
  expect(result.current.status).toBe("loading");
  const book = { time: 5, bids: [[99, 1]], asks: [[101, 2]] } as OrderBook;
  act(() => bookSinks[0]!.next(book));
  expect(result.current).toMatchObject({ status: "ready", book });
  unmount();
  expect(bookSinks[0]!.closed).toBe(true);
});
