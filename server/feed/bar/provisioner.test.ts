// Purpose: Verify Bars routing and snapshot/update ordering.

import { expect, it } from "vitest";
import { Deferred, Effect, Exit, Queue, Schema, Stream } from "effect";
import type { DatasetFailure } from "@openchart/server/data/dataset";
import {
  ccxtBars,
  ccxtMarkets,
} from "@openchart/server/data/providers/ccxt/datasets/definitions";
import { BarsRequest } from "@openchart/feed";
import { ProviderId } from "@openchart/market";
import { makeDataset } from "@openchart/server/data";
import { provisionBars } from "./provisioner";

const request = Schema.decodeUnknownSync(BarsRequest)({
  provider: "ccxt",
  listing: {
    symbol: "BTC/USDT",
    name: "BTC / USDT",
    class: "crypto",
    venue: "binance",
    currency: "USDT",
  },
  resolution: "1m",
  adjustment: "raw",
  session: "24h",
  from: 0,
  to: "now",
  countBack: 500,
});
function frame(close: number, asOf = 1, final = false, times = [1]) {
  return ccxtBars.frame.create({
    labels: { symbol: "BTC/USDT" },
    rows: times.map((time) => ({
      time,
      open: 1,
      high: close,
      low: 1,
      close,
      volume: 1,
      final,
      asOf,
    })),
  });
}
const empty = () => frame(0, 0, false, []);

it("routes Bars only to the requested provider and preserves absent historical updates", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        let calls = 0;
        const dataset = yield* makeDataset(ccxtBars, {
          select: (query) =>
            query.count !== undefined
              ? Effect.succeed(empty())
              : Effect.sync(() => {
                  calls++;
                  return frame(2);
                }),
          stream: () => Effect.succeed(Stream.never),
        });
        const bars = yield* provisionBars([dataset]);
        const session = yield* bars.observe({ ...request, to: 100 });
        expect(session.snapshot.data.get(0)?.close).toBe(2);
        expect(session.updates).toBeUndefined();
        expect(calls).toBe(1);
        const missing = yield* bars
          .observe({
            ...request,
            provider: Schema.decodeUnknownSync(ProviderId)("unknown"),
          })
          .pipe(Effect.flip);
        expect(missing.reason).toMatchObject({
          _tag: "Feed.SourceUnavailable",
          provider: "unknown",
        });
        expect(calls).toBe(1);
      }),
    ),
  );
});

it.each(["binance", "yfinance", "tradingview"])(
  "reports %s listings as retired, never routing them elsewhere",
  async (provider) => {
    const reason = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const dataset = yield* makeDataset(ccxtBars, {
            select: () => Effect.die("a retired listing reached CCXT"),
            stream: () => Effect.die("a retired listing reached CCXT"),
          });
          const bars = yield* provisionBars([dataset]);
          const id = Schema.decodeUnknownSync(ProviderId)(provider);
          const capabilities = yield* bars
            .getCapabilities({ provider: id, listing: request.listing })
            .pipe(Effect.flip);
          expect(capabilities.reason._tag).toBe("Feed.SourceRetired");
          return (yield* bars
            .observe({ ...request, provider: id })
            .pipe(Effect.flip)).reason;
        }),
      ),
    );
    expect(reason).toMatchObject({ _tag: "Feed.SourceRetired", provider });
  },
);

it("opens upstream before history and never applies stale buffered versions over the snapshot", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<
          ReturnType<typeof frame>,
          DatasetFailure
        >();
        let subscribed = false;
        const selected = yield* Deferred.make<void>();
        const dataset = yield* makeDataset(ccxtBars, {
          stream: () =>
            Effect.sync(() => {
              subscribed = true;
              return Stream.fromQueue(queue);
            }),
          select: (query) =>
            query.count !== undefined
              ? Effect.succeed(empty())
              : Effect.gen(function* () {
                  expect(subscribed).toBe(true);
                  yield* Queue.offer(queue, frame(1, 1));
                  yield* Deferred.succeed(selected, undefined);
                  return frame(2, 2);
                }),
        });
        const bars = yield* provisionBars([dataset]);
        const session = yield* bars.observe(request);
        expect(session.snapshot.data.get(0)?.close).toBe(2);
        yield* Deferred.await(selected);
        // Published after snapshot return, before consumer starts its Stream.
        yield* Queue.offer(queue, frame(3, 3));
        const updates = session.updates;
        if (!updates) throw new Error("Missing live updates");
        const batches = yield* updates.pipe(Stream.take(1), Stream.runCollect);
        expect(
          batches.flatMap((frame) => [...frame].map((row) => row.close)),
        ).toEqual([3]);
      }),
    ),
  );
});

it("never revises or reopens a closed bar, so Tea never sees a committed revision", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<
          ReturnType<typeof frame>,
          DatasetFailure
        >();
        const dataset = yield* makeDataset(ccxtBars, {
          select: (query) =>
            Effect.succeed(
              query.count === undefined ? frame(2, 100, true) : empty(),
            ),
          stream: () => Effect.succeed(Stream.fromQueue(queue)),
        });
        const bars = yield* provisionBars([dataset]);
        const session = yield* bars.observe(request);
        if (!session.updates) throw new Error("Missing live stream");
        yield* Queue.offer(queue, frame(1, 101, false));
        yield* Queue.offer(queue, frame(3, 102, true));
        yield* Queue.offer(queue, frame(4, 103, false, [2]));
        const delivered = yield* session.updates.pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        // Only the next bar arrives; neither the reopen nor the correction does.
        expect(
          delivered.flatMap((frame) =>
            [...frame].map(({ time, close }) => [time, close]),
          ),
        ).toEqual([[2, 4]]);
      }),
    ),
  );
});

it("does not drop newly available bars after an empty snapshot", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const dataset = yield* makeDataset(ccxtBars, {
          select: () => Effect.succeed(empty()),
          stream: () => Effect.succeed(Stream.succeed(frame(3))),
        });
        const bars = yield* provisionBars([dataset]);
        const session = yield* bars.observe(request);
        if (!session.updates) throw new Error("Missing live updates");
        expect(session.snapshot.data.numRows).toBe(0);
        const batches = yield* session.updates.pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        expect(
          batches.flatMap((frame) => [...frame].map((row) => row.time)),
        ).toEqual([1]);
      }),
    ),
  );
});

it("ignores unrelated datasets when provisioning Bars", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const symbols = yield* makeDataset(ccxtMarkets, {
          select: () => Effect.succeed([]),
          search: () => Effect.succeed([]),
        });
        const bars = yield* provisionBars([symbols]);
        expect(yield* bars.getCapabilities(request)).toEqual([]);
      }),
    ),
  );
});

it("dies when two Bars Datasets route the same provider", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const implementation = {
          select: () => Effect.succeed(frame(1)),
          stream: () => Effect.succeed(Stream.never),
        };
        const first = yield* makeDataset(ccxtBars, implementation);
        const second = yield* makeDataset(ccxtBars, implementation);
        expect(
          Exit.hasDies(yield* Effect.exit(provisionBars([first, second]))),
        ).toBe(true);
      }),
    ),
  );
});

it("keeps bars fetched before the requested from, and never revises them live", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<
          ReturnType<typeof frame>,
          DatasetFailure
        >();
        const dataset = yield* makeDataset(ccxtBars, {
          select: (query) =>
            Effect.succeed(
              query.count === undefined
                ? frame(2, 100, true, [20])
                : frame(1, 100, true, [1, 10]),
            ),
          stream: () => Effect.succeed(Stream.fromQueue(queue)),
        });
        const feed = yield* provisionBars([dataset]);
        const session = yield* feed.observe({
          ...request,
          from: 15,
          countBack: 2,
        });
        expect([...session.snapshot.data].map((row) => row.time)).toEqual([
          10, 20,
        ]);
        expect(session.snapshot.range.from).toBe(10);
        expect(session.snapshot.hasMoreBefore).toBe(true);
        if (!session.updates) throw new Error("Missing live updates");
        // Bar 10 is older than the newest bar, 20: updates only move forward.
        yield* Queue.offer(queue, frame(0, 99, false, [10]));
        yield* Queue.offer(queue, frame(3, 101, true, [10]));
        yield* Queue.offer(queue, frame(5, 102, false, [30]));
        const batches = yield* session.updates.pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        expect(
          batches.flatMap((frame) =>
            [...frame].map(({ time, close }) => [time, close]),
          ),
        ).toEqual([[30, 5]]);
      }),
    ),
  );
});

it("preserves native gaps, labels and metadata through snapshots and updates", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const initial = frame(NaN, 100, true);
        const update = frame(NaN, 101, true, [2]);
        const dataset = yield* makeDataset(ccxtBars, {
          select: (query) =>
            Effect.succeed(query.count === undefined ? initial : empty()),
          stream: () => Effect.succeed(Stream.succeed(update)),
        });
        const feed = yield* provisionBars([dataset]);
        const observation = yield* feed.observe(request);
        expect(observation.snapshot.data).toBe(initial);
        if (!observation.updates) throw new Error("Missing updates");
        const received = yield* Stream.runCollect(observation.updates);
        expect(received).toEqual([update]);
        expect(received[0]).toBe(update);
      }),
    ),
  );
});
