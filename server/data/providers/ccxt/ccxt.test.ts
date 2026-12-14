// Purpose: Exercise CCXT market search, OHLCV pagination, live streams, error mapping and activation.

import {
  ConfigProvider,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Scope,
  Stream,
} from "effect";
import {
  BadSymbol,
  DDoSProtection,
  ExchangeNotAvailable,
  NetworkError,
  NotSupported,
  NullResponse,
  PermissionDenied,
  RateLimitExceeded,
  RestrictedLocation,
  type Market,
  type OHLCV,
  type OrderBook,
  type Trade,
} from "ccxt";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ProviderId } from "@openchart/market";
import { ConfigProviderUpdates } from "@openchart/server/config/provider";
import type { Dataset } from "@openchart/server/data/dataset";
import {
  ccxtBars,
  ccxtMarkets,
} from "@openchart/server/data/providers/ccxt/datasets/definitions";
import { CcxtProvider } from "./ccxt";
import {
  makeExchanges,
  ohlcvPageLimit,
  type CcxtExchange,
  type CcxtOptions,
} from "./client";
import { ccxtReason } from "./errors";
import {
  bucketEnd,
  selectBars,
  streamBars,
} from "@openchart/server/data/providers/ccxt/datasets/bars";
import {
  makeMarketCatalog,
  searchMarkets,
  selectMarkets,
} from "./datasets/markets";
import { ccxtBarsFeed } from "./feed/bars";
import { ccxtTradesSource } from "./feed/orderflow";
import {
  selectTrades,
  streamTrades,
} from "@openchart/server/data/providers/ccxt/datasets/trades";
import {
  selectBook,
  streamBook,
} from "@openchart/server/data/providers/ccxt/datasets/orderbook";
import { ccxtTrades } from "@openchart/server/data/providers/ccxt/datasets/definitions";
import { marketListing } from "./feed/symbology";

const minute = 60_000;

const market = (
  symbol: string,
  fields: Partial<Record<string, unknown>> = {},
): Market => {
  const [pair = symbol, settle] = symbol.split(":");
  const [base, quote] = pair.split("/");
  return {
    id: symbol.replace(/[/:]/g, ""),
    symbol,
    base,
    quote,
    settle,
    type: settle ? "swap" : "spot",
    active: true,
    contract: settle !== undefined,
    linear: settle === undefined ? undefined : settle === quote,
    inverse: settle === undefined ? undefined : settle !== quote,
    ...fields,
  } as unknown as Market;
};

const candle = (time: number, close = 11): OHLCV => [
  time,
  10,
  12,
  9,
  close,
  20,
];

interface Fake extends CcxtExchange {
  features?: unknown;
  readonly calls: { since?: number; limit?: number }[];
  /** Resolve the next pending watchOHLCV call. */
  push(candles: OHLCV[]): void;
  closed: boolean;
  marketLoads: boolean[];
  installed: Readonly<Record<string, Market>>[];
  /** watchOHLCV calls, and unWatchOHLCV calls by symbol. */
  watches: number;
  unwatched: string[];
  /** fetchTrades calls. */
  readonly tradeCalls: { since?: number; limit?: number }[];
  /** Resolve the next pending watchTrades call. */
  pushTrades(trades: Trade[]): void;
  /** Resolve the next pending watchOrderBook call. */
  pushBook(book: OrderBook): void;
}

function fake(
  id: string,
  options: {
    readonly markets?: readonly Market[];
    readonly candles?: readonly OHLCV[];
    readonly pageCap?: number;
    readonly ignoreSince?: boolean;
    readonly watch?: boolean;
    readonly timeframes?: Readonly<Record<string, string>>;
    readonly loadMarkets?: () => Promise<Readonly<Record<string, Market>>>;
    readonly fetchOHLCV?: () => Promise<OHLCV[]>;
    readonly trades?: readonly Trade[];
    readonly ignoreTradesSince?: boolean;
    readonly book?: OrderBook;
  } = {},
): Fake {
  const markets = Object.fromEntries(
    (options.markets ?? [market("BTC/USDT")]).map((m) => [m!.symbol, m]),
  );
  const candles = options.candles ?? [];
  const waiting: ((candles: OHLCV[]) => void)[] = [];
  const queued: OHLCV[][] = [];
  const trades = options.trades ?? [];
  const tradeWaiting: ((trades: Trade[]) => void)[] = [];
  const tradeQueued: Trade[][] = [];
  const bookWaiting: ((book: OrderBook) => void)[] = [];
  // Like CCXT's maintained book: a later watch call gets the newest unread book.
  let bookPending: OrderBook | undefined;
  const self: Fake = {
    id,
    has: {
      fetchOHLCV: true,
      watchOHLCV: options.watch ?? true,
      fetchTrades: true,
      watchTrades: true,
      fetchOrderBook: true,
      watchOrderBook: true,
    },
    timeframes: options.timeframes ?? { "1m": "1m", "1h": "1h", "1M": "1M" },
    features: { spot: { fetchOHLCV: { limit: 1000 } } },
    calls: [],
    closed: false,
    marketLoads: [],
    installed: [],
    setMarkets: (installed) => {
      self.installed.push(installed);
      return installed;
    },
    loadMarkets: (reload = false) => {
      self.marketLoads.push(reload);
      return options.loadMarkets?.() ?? Promise.resolve(markets);
    },
    fetchOHLCV: (_symbol, _timeframe, since, limit = 1000) => {
      self.calls.push({ since, limit });
      if (options.fetchOHLCV) return options.fetchOHLCV();
      const page =
        since === undefined || options.ignoreSince
          ? candles.slice(-limit)
          : candles
              .filter((row) => row[0]! >= since)
              .slice(0, Math.min(limit, options.pageCap ?? limit));
      return Promise.resolve(page);
    },
    watches: 0,
    unwatched: [],
    unWatchOHLCV: (symbol) => {
      self.unwatched.push(symbol);
      return Promise.resolve();
    },
    watchOHLCV: () =>
      new Promise((resolve) => {
        self.watches += 1;
        const next = queued.shift();
        if (next) resolve(next);
        else waiting.push(resolve);
      }),
    push: (candles) => {
      const resolve = waiting.shift();
      if (resolve) resolve(candles);
      else queued.push(candles);
    },
    tradeCalls: [],
    fetchTrades: (_symbol, since, limit = 500) => {
      self.tradeCalls.push({ since, limit });
      return Promise.resolve(
        since === undefined || options.ignoreTradesSince
          ? trades.slice(-limit)
          : trades.filter((t) => t.timestamp! >= since).slice(0, limit),
      );
    },
    watchTrades: () =>
      new Promise((resolve) => {
        const next = tradeQueued.shift();
        if (next) resolve(next);
        else tradeWaiting.push(resolve);
      }),
    unWatchTrades: (symbol) => {
      self.unwatched.push(symbol);
      return Promise.resolve();
    },
    pushTrades: (batch) => {
      const resolve = tradeWaiting.shift();
      if (resolve) resolve(batch);
      else tradeQueued.push(batch);
    },
    fetchOrderBook: () =>
      options.book
        ? Promise.resolve(options.book)
        : Promise.reject(new NetworkError("no book")),
    watchOrderBook: () =>
      new Promise((resolve) => {
        if (bookPending) {
          resolve(bookPending);
          bookPending = undefined;
        } else bookWaiting.push(resolve);
      }),
    unWatchOrderBook: (symbol) => {
      self.unwatched.push(symbol);
      return Promise.resolve();
    },
    pushBook: (book) => {
      const waiting = bookWaiting.splice(0);
      if (waiting.length === 0) bookPending = book;
      for (const resolve of waiting) resolve(book);
    },
    close: () => {
      self.closed = true;
      return Promise.resolve();
    },
  };
  return self;
}

const withExchanges = <A, E>(
  exchanges: readonly Fake[],
  run: (
    pool: Effect.Success<ReturnType<typeof makeExchanges>>,
  ) => Effect.Effect<A, E, Scope.Scope>,
  options: CcxtOptions = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      makeExchanges({
        ...options,
        exchanges: exchanges.map((exchange) => exchange.id),
        create: (id) => exchanges.find((exchange) => exchange.id === id)!,
      }).pipe(Effect.flatMap(run)),
    ),
  );

type Pool = Effect.Success<ReturnType<typeof makeExchanges>>;
// A fresh, unsaved catalog per read.
const search = (pool: Pool, query: Parameters<typeof searchMarkets>[2]) =>
  makeMarketCatalog(pool, undefined).pipe(
    Effect.flatMap((catalog) => searchMarkets(pool, catalog, query)),
  );
const select = (pool: Pool, query: Parameters<typeof selectMarkets>[2]) =>
  makeMarketCatalog(pool, undefined).pipe(
    Effect.flatMap((catalog) => selectMarkets(pool, catalog, query)),
  );

describe("CCXT errors", () => {
  it("maps the CCXT hierarchy to Dataset reasons, subclasses first", () => {
    for (const [error, tag] of [
      [new RateLimitExceeded("x"), "Dataset.RateLimited"],
      [new DDoSProtection("x"), "Dataset.RateLimited"],
      [new PermissionDenied("x"), "Dataset.AccessDenied"],
      [new RestrictedLocation("x"), "Dataset.AccessDenied"],
      [new BadSymbol("x"), "Dataset.NotFound"],
      [new NotSupported("x"), "Dataset.Unsupported"],
      [new NullResponse("x"), "Dataset.InvalidResult"],
      [new ExchangeNotAvailable("x"), "Dataset.Unavailable"],
      [new NetworkError("x"), "Dataset.Unavailable"],
      [new Error("x"), "Dataset.Unavailable"],
    ] as const)
      expect(ccxtReason(error)._tag).toBe(tag);
  });
});

describe("CCXT markets", () => {
  const kraken = () =>
    fake("kraken", {
      markets: [
        market("BTC/USD"),
        market("ETH/USD"),
        market("WBTC/USD"),
        market("OLD/USD", { active: false }),
        market("BTC-OPT", { type: "option" }),
      ],
    });
  const bybit = () =>
    fake("bybit", {
      markets: [market("BTC/USDT"), market("BTC/USDT:USDT")],
    });

  it("lists active spot and contract markets per exchange", async () => {
    const rows = await withExchanges([kraken(), bybit()], (pool) =>
      select(pool, {}),
    );
    expect(rows.map((row) => `${row.exchange}:${row.symbol}`)).toEqual([
      "kraken:BTC/USD",
      "kraken:ETH/USD",
      "kraken:WBTC/USD",
      "bybit:BTC/USDT",
      "bybit:BTC/USDT:USDT",
    ]);
    expect(rows.at(-1)).toMatchObject({ type: "swap", settle: "USDT" });
  });

  it("matches without separators, ranks exact and prefix hits, and scopes by exchange", async () => {
    const pool = [kraken(), bybit()];
    const hits = await withExchanges(pool, (exchanges) =>
      search(exchanges, { query: "btcusd" }),
    );
    expect(hits.map((row) => `${row.exchange}:${row.symbol}`)).toEqual([
      "kraken:BTC/USD",
      "bybit:BTC/USDT",
      "bybit:BTC/USDT:USDT",
      "kraken:WBTC/USD",
    ]);
    const scoped = await withExchanges(pool, (exchanges) =>
      search(exchanges, { query: "BYBIT:BTC/USDT:USDT", limit: 1 }),
    );
    expect(scoped.map((row) => row.symbol)).toEqual(["BTC/USDT:USDT"]);
  });

  it("skips a failing exchange, and fails only when every exchange fails", async () => {
    const down = fake("okx", {
      loadMarkets: () => Promise.reject(new ExchangeNotAvailable("down")),
    });
    const hits = await withExchanges([down, kraken()], (pool) =>
      search(pool, { query: "ETH" }),
    );
    expect(hits.map((row) => row.symbol)).toEqual(["ETH/USD"]);
    const error = await withExchanges([down], (pool) =>
      Effect.flip(search(pool, { query: "ETH" })),
    );
    expect(error.reason._tag).toBe("Dataset.Unavailable");
    // A complete enumeration never succeeds partially.
    const partial = await withExchanges([down, kraken()], (pool) =>
      Effect.flip(select(pool, {})),
    );
    expect(partial.reason._tag).toBe("Dataset.Unavailable");
  });

  it("answers from a saved catalog at once and refreshes a stale one in the background", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ccxt-catalog-"));
    try {
      // The first launch loads from the exchange and saves the catalog.
      await withExchanges([kraken()], (pool) =>
        Effect.gen(function* () {
          const catalog = yield* makeMarketCatalog(pool, directory);
          expect((yield* catalog.rows("kraken")).length).toBe(3);
        }),
      );
      // The next launch answers from the file without waiting for the exchange.
      let release!: () => void;
      const slow = fake("kraken", {
        loadMarkets: () =>
          new Promise((resolve) => {
            release = () => resolve({ "SOL/USD": market("SOL/USD") });
          }),
      });
      const saved = JSON.parse(
        await readFile(join(directory, "kraken.json"), "utf8"),
      ) as { savedAt: number };
      expect(saved.savedAt).toBeGreaterThan(0);
      await withExchanges([slow], (pool) =>
        Effect.gen(function* () {
          const catalog = yield* makeMarketCatalog(pool, directory);
          const rows = yield* catalog.rows("kraken");
          expect(rows.map((row) => row.symbol)).toContain("BTC/USD");
          // Fresh saved rows trigger no refresh.
          expect(slow.marketLoads).toEqual([]);
        }),
      );
      // A stale file still answers at once while a refresh replaces it.
      await writeFile(
        join(directory, "kraken.json"),
        JSON.stringify({ ...saved, savedAt: 1 }),
      );
      await withExchanges([slow], (pool) =>
        Effect.gen(function* () {
          const catalog = yield* makeMarketCatalog(pool, directory);
          const stale = yield* catalog.rows("kraken");
          expect(stale.map((row) => row.symbol)).toContain("BTC/USD");
          // The refresh starts in the background; the answer did not wait for it.
          yield* Effect.promise(() =>
            vi.waitFor(() => expect(slow.marketLoads).toHaveLength(1)),
          );
          release();
          yield* Effect.promise(() =>
            vi.waitFor(async () => {
              const file = JSON.parse(
                await readFile(join(directory, "kraken.json"), "utf8"),
              ) as { rows: { symbol: string }[] };
              expect(file.rows.map((row) => row.symbol)).toEqual(["SOL/USD"]);
            }),
          );
          expect((yield* catalog.rows("kraken")).map((r) => r.symbol)).toEqual([
            "SOL/USD",
          ]);
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("a search that stops waiting never cancels a slow first load", async () => {
    let release!: () => void;
    const slow = fake("gate", {
      loadMarkets: () =>
        new Promise((resolve) => {
          release = () => resolve({ "SOL/USDT": market("SOL/USDT") });
        }),
    });
    await withExchanges([slow, kraken()], (pool) =>
      Effect.gen(function* () {
        const catalog = yield* makeMarketCatalog(pool, undefined);
        const first = yield* catalog.rows("gate", 20).pipe(Effect.flip);
        expect(first.reason._tag).toBe("Dataset.Unavailable");
        // Past its deadline, a later read fails at once instead of waiting again.
        yield* Effect.sleep(30);
        const started = Date.now();
        const again = yield* catalog.rows("gate", 20).pipe(Effect.flip);
        expect(again.reason._tag).toBe("Dataset.Unavailable");
        expect(Date.now() - started).toBeLessThan(15);
        release();
        yield* Effect.promise(() =>
          vi.waitFor(async () => {
            const rows = await Effect.runPromise(catalog.rows("gate", 0));
            expect(rows.map((row) => row.symbol)).toEqual(["SOL/USDT"]);
          }),
        );
        expect(slow.marketLoads).toEqual([false]);
      }),
    );
  });

  it("ignores an unreadable saved catalog and replaces it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ccxt-catalog-"));
    try {
      await writeFile(join(directory, "kraken.json"), "{not json");
      const rows = await withExchanges([kraken()], (pool) =>
        makeMarketCatalog(pool, directory).pipe(
          Effect.flatMap((catalog) => catalog.rows("kraken")),
        ),
      );
      expect(rows).toHaveLength(3);
      expect(
        JSON.parse(await readFile(join(directory, "kraken.json"), "utf8")),
      ).toMatchObject({ version: 1 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reloads markets after a failed load instead of reusing CCXT's failed promise", async () => {
    let attempts = 0;
    const flaky = fake("kraken", {
      loadMarkets: () =>
        ++attempts === 1
          ? Promise.reject(new NetworkError("reset"))
          : Promise.resolve({ "BTC/USD": market("BTC/USD") }),
    });
    await withExchanges([flaky], (pool) =>
      Effect.gen(function* () {
        yield* Effect.flip(pool.markets("kraken"));
        yield* pool.markets("kraken");
        yield* pool.markets("kraken");
      }),
    );
    // The successful retry is kept; later calls answer from memory.
    expect(flaky.marketLoads).toEqual([false, true]);
  });

  it("restores saved exchange markets at once and refreshes stale ones through a separate instance", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ccxt-markets-"));
    const path = join(directory, "kraken.markets.json");
    const launch = <A>(
      created: Fake[],
      run: (pool: Pool) => Effect.Effect<A, unknown, Scope.Scope>,
    ) =>
      Effect.runPromise(
        Effect.scoped(
          makeExchanges({
            exchanges: ["kraken"],
            create: () => created.shift()!,
            catalogDirectory: directory,
          }).pipe(Effect.flatMap(run)),
        ),
      );
    const settled = (check: () => unknown) =>
      Effect.promise(() => vi.waitFor(check));
    try {
      // The first launch downloads markets and saves them.
      const first = kraken();
      await launch([first], (pool) =>
        Effect.gen(function* () {
          yield* pool.markets("kraken");
          yield* settled(() => readFile(path, "utf8"));
        }),
      );
      expect(first.marketLoads).toEqual([false]);
      // The next launch installs the saved markets without a download.
      const second = kraken();
      await launch([second], (pool) =>
        Effect.gen(function* () {
          const { markets } = yield* pool.markets("kraken");
          expect(Object.keys(markets)).toContain("BTC/USD");
        }),
      );
      expect(second.marketLoads).toEqual([]);
      expect(second.installed).toHaveLength(1);
      // Stale markets still answer at once; a separate instance refreshes
      // them, so the live instance never holds requests behind a reload.
      const saved = JSON.parse(await readFile(path, "utf8")) as object;
      await writeFile(path, JSON.stringify({ ...saved, savedAt: 1 }));
      let release!: () => void;
      const live = kraken();
      const fresh = fake("kraken", {
        loadMarkets: () =>
          new Promise((resolve) => {
            release = () => resolve({ "SOL/USD": market("SOL/USD") });
          }),
      });
      await launch([live, fresh], (pool) =>
        Effect.gen(function* () {
          expect((yield* pool.markets("kraken")).at).toBe(1);
          yield* settled(() => expect(fresh.marketLoads).toEqual([true]));
          release();
          yield* settled(() => expect(live.installed).toHaveLength(2));
          expect(Object.keys(live.installed[1]!)).toEqual(["SOL/USD"]);
          yield* settled(() => expect(fresh.closed).toBe(true));
          const { markets } = yield* pool.markets("kraken");
          expect(Object.keys(markets)).toEqual(["SOL/USD"]);
          yield* settled(async () =>
            expect(
              Object.keys(JSON.parse(await readFile(path, "utf8")).markets),
            ).toEqual(["SOL/USD"]),
          );
        }),
      );
      expect(live.marketLoads).toEqual([]);
      // An unreadable file falls back to a download.
      await writeFile(path, "{");
      const cold = kraken();
      await launch([cold], (pool) => pool.markets("kraken"));
      expect(cold.marketLoads).toEqual([false]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("adapts markets to listings named by exchange id", () => {
    expect(
      marketListing({
        exchange: "bybit",
        symbol: "BTC/USDT:USDT",
        id: "BTCUSDT",
        base: "BTC",
        quote: "USDT",
        settle: "USDT",
        type: "swap",
      }),
    ).toEqual({
      symbol: "BTC/USDT:USDT",
      name: "BTC / USDT Perpetual",
      class: "crypto",
      marketType: "perpetual",
      venue: "bybit",
      currency: "USDT",
    });
    expect(
      marketListing({
        exchange: "okx",
        symbol: "BTC/USD:BTC-261225",
        id: "BTC-USD-261225",
        base: "BTC",
        quote: "USD",
        type: "future",
        expiry: Date.UTC(2026, 11, 25),
      }),
    ).toMatchObject({
      name: "BTC / USD Future 2026-12-25",
      class: "future",
      marketType: "future",
    });
  });
});

describe("CCXT bars", () => {
  const times = Array.from({ length: 20 }, (_, i) => (i + 1) * minute);
  const key = {
    exchange: "kraken",
    symbol: "BTC/USDT",
    timeframe: "1m" as const,
  };

  it("pages forward past an exchange's silent cap without skipping candles", async () => {
    const exchange = fake("kraken", {
      candles: times.map((time) => candle(time)),
      pageCap: 3,
    });
    const data = await withExchanges([exchange], (pool) =>
      selectBars(pool, {
        ...key,
        time: { from: 2 * minute, to: 12 * minute },
      }),
    );
    expect([...data].map((row) => row.time)).toEqual(times.slice(1, 11));
    expect(data.get(0)).toMatchObject({ final: true, volume: 20 });
    // Ten one-minute buckets, plus the one containing since.
    expect(exchange.calls[0]).toEqual({ since: 2 * minute, limit: 11 });
  });

  it("reads a count backward in windows from the end", async () => {
    const exchange = fake("kraken", {
      candles: times.map((time) => candle(time)),
    });
    exchange.features = { spot: { fetchOHLCV: { limit: 4 } } } as never;
    const data = await withExchanges([exchange], (pool) =>
      selectBars(pool, { ...key, time: { to: 15 * minute }, count: 6 }),
    );
    expect([...data].map((row) => row.time)).toEqual(times.slice(8, 14));
    const all = await withExchanges([exchange], (pool) =>
      selectBars(pool, { ...key, time: { to: 15 * minute }, count: 100 }),
    );
    expect(all.numRows).toBe(14);
  });

  it("ends a read when the exchange ignores since", async () => {
    const exchange = fake("kraken", {
      candles: times.map((time) => candle(time)),
      ignoreSince: true,
    });
    const data = await withExchanges([exchange], (pool) =>
      selectBars(pool, {
        ...key,
        time: { from: 30 * minute, to: 40 * minute },
      }),
    );
    expect(data.numRows).toBe(0);
    expect(exchange.calls).toHaveLength(1);
  });

  it("rejects partial and unordered candles, unknown markets and timeframes", async () => {
    const cases = [
      [
        fake("kraken", {
          fetchOHLCV: async () => [[minute, 1, 2, 0.5, 1.5, undefined]],
        }),
        key,
        "Dataset.IncompleteData",
      ],
      [
        fake("kraken", {
          fetchOHLCV: async () => [candle(2 * minute), candle(minute)],
        }),
        key,
        "Dataset.InvalidResult",
      ],
      [fake("kraken"), { ...key, symbol: "NOPE/USD" }, "Dataset.NotFound"],
      [
        fake("kraken"),
        { ...key, timeframe: "1s" as const },
        "Dataset.Unsupported",
      ],
      [fake("kraken"), { ...key, exchange: "okx" }, "Dataset.NotFound"],
    ] as const;
    for (const [exchange, query, tag] of cases) {
      const error = await withExchanges([exchange], (pool) =>
        Effect.flip(selectBars(pool, { ...query, time: {}, count: 2 })),
      );
      expect(error.reason._tag).toBe(tag);
    }
  });

  it("ends calendar months on the next UTC month", () => {
    expect(bucketEnd(Date.UTC(2026, 1, 1), "1M")).toBe(Date.UTC(2026, 2, 1));
    expect(bucketEnd(minute, "1m")).toBe(2 * minute);
  });

  it("uses the documented OHLCV page size for the market type", () => {
    const features = {
      spot: { fetchOHLCV: { limit: 1000 } },
      swap: {
        linear: { fetchOHLCV: { limit: 500 } },
        inverse: { fetchOHLCV: { limit: 200 } },
      },
    };
    expect(ohlcvPageLimit({ features }, market("BTC/USDT"))).toBe(1000);
    expect(ohlcvPageLimit({ features }, market("BTC/USDT:USDT"))).toBe(500);
    expect(ohlcvPageLimit({ features }, market("BTC/USD:BTC"))).toBe(200);
    expect(ohlcvPageLimit({}, market("BTC/USDT"))).toBe(100);
  });
});

/** Pull one frame at a time from a stream; pulls otherwise return batches. */
const frames = Effect.fn(function* <A, E>(stream: Stream.Stream<A, E>) {
  const pull = yield* Stream.toPull(stream);
  const buffered: A[] = [];
  return Effect.suspend(() =>
    buffered.length > 0
      ? Effect.succeed(buffered.shift()!)
      : pull.pipe(
          Effect.map((batch) => {
            buffered.push(...batch);
            return buffered.shift()!;
          }),
        ),
  );
});

describe("CCXT live bars", () => {
  const query = {
    exchange: "kraken",
    symbol: "BTC/USDT",
    timeframe: "1m" as const,
  };

  it("streams watched candles without REST reads, and drains on retirement", async () => {
    const exchange = fake("kraken");
    const data = await withExchanges([exchange], (pool) =>
      Effect.gen(function* () {
        const retired = yield* Deferred.make<void>();
        const updates = yield* streamBars(pool, query, retired, {});
        const pull = yield* frames(updates);
        exchange.push([candle(2 * minute, 12)]);
        const first = yield* pull;
        exchange.push([candle(3 * minute, 15)]);
        const next = yield* pull;
        exchange.push([candle(4 * minute, 16)]);
        yield* Effect.promise(() =>
          vi.waitFor(() => expect(exchange.watches).toBe(3)),
        );
        yield* Deferred.succeed(retired, undefined);
        // Retirement ends the stream after accepted updates drain.
        const rest = yield* Stream.runCollect(updates);
        expect(
          rest.flatMap((frame) => [...frame].map((row) => row.close)),
        ).toEqual([16]);
        return [first, next];
      }),
    );
    expect(
      data.flatMap((frame) => [...frame].map((row) => [row.time, row.close])),
    ).toEqual([
      [2 * minute, 12],
      [3 * minute, 15],
    ]);
    expect(exchange.calls).toEqual([]);
  });

  it("shares one watch per pair, and unsubscribes only after the last reader lingers out", async () => {
    const exchange = fake("kraken", { candles: [candle(minute, 13)] });
    await withExchanges(
      [exchange],
      (pool) =>
        Effect.gen(function* () {
          const retired = yield* Deferred.make<void>();
          const reader = Effect.fn(function* (scope: Scope.Closeable) {
            return yield* frames(
              yield* streamBars(pool, query, retired, {}),
            ).pipe(Scope.provide(scope));
          });
          const first = yield* Scope.make();
          const second = yield* Scope.make();
          const a = yield* reader(first).pipe(Scope.provide(first));
          const b = yield* reader(second).pipe(Scope.provide(second));
          exchange.push([candle(2 * minute, 12)]);
          expect((yield* a).get(0)?.close).toBe(12);
          expect((yield* b).get(0)?.close).toBe(12);
          // Closing one reader neither unsubscribes nor fails the other.
          yield* Scope.close(first, Exit.void);
          exchange.push([candle(3 * minute, 15)]);
          expect((yield* b).get(0)?.close).toBe(15);
          expect(exchange.watches).toBe(3);
          expect(exchange.unwatched).toEqual([]);
          // The last reader leaves; the watch lingers out, then unsubscribes.
          yield* Scope.close(second, Exit.void);
          expect(exchange.unwatched).toEqual([]);
          yield* Effect.promise(() =>
            vi.waitFor(() => expect(exchange.unwatched).toEqual(["BTC/USDT"])),
          );
        }),
      { watchLingerMs: 10 },
    );
  });

  it("never lets a failed lingering watch unsubscribe the pair's next watch", async () => {
    const exchange = fake("kraken");
    const watch = exchange.watchOHLCV.bind(exchange);
    let fail: ((error: unknown) => void) | undefined;
    exchange.watchOHLCV = (...args) =>
      fail === undefined
        ? new Promise((_, reject) => {
            exchange.watches += 1;
            fail = reject;
          })
        : watch(...args);
    await withExchanges(
      [exchange],
      (pool) =>
        Effect.gen(function* () {
          const retired = yield* Deferred.make<void>();
          const first = yield* Scope.make();
          yield* streamBars(pool, query, retired, {}).pipe(
            Scope.provide(first),
          );
          yield* Effect.promise(() =>
            vi.waitFor(() => expect(fail).toBeDefined()),
          );
          // The last reader leaves, so the watch lingers, then fails for good.
          yield* Scope.close(first, Exit.void);
          fail!(new NotSupported("kraken dropped the stream"));
          yield* Effect.sleep("20 millis");
          // A new reader subscribes the pair again before the linger ends.
          const pull = yield* frames(
            yield* streamBars(pool, query, retired, {}),
          );
          exchange.push([candle(2 * minute, 12)]);
          expect((yield* pull).get(0)?.close).toBe(12);
          // The failed watch's linger runs out without unsubscribing it.
          yield* Effect.sleep("80 millis");
          expect(exchange.unwatched).toEqual([]);
          exchange.push([candle(3 * minute, 15)]);
          expect((yield* pull).get(0)?.close).toBe(15);
        }),
      { watchLingerMs: 40 },
    );
  });

  it("reconnects a dropped watch and backfills the candles it missed", async () => {
    const exchange = fake("kraken", {
      candles: [candle(2 * minute, 20), candle(3 * minute, 30)],
    });
    const watch = exchange.watchOHLCV.bind(exchange);
    let drops = 1;
    exchange.watchOHLCV = (...args) => {
      if (exchange.watches === 1 && drops-- > 0) {
        exchange.watches += 1;
        return Promise.reject(new NetworkError("closed"));
      }
      return watch(...args);
    };
    const data = await withExchanges(
      [exchange],
      (pool) =>
        Effect.gen(function* () {
          const updates = yield* streamBars(
            pool,
            query,
            yield* Deferred.make<void>(),
            {},
          );
          const pull = yield* frames(updates);
          exchange.push([candle(minute, 10)]);
          yield* pull; // first update
          exchange.push([candle(4 * minute, 40)]);
          return [yield* pull, yield* pull];
        }),
      { watchRetryMs: 1 },
    );
    // REST from the last seen candle fills the gap, then the watch resumes.
    expect(exchange.calls.at(-1)).toEqual({ since: minute, limit: 1000 });
    expect(data.flatMap((frame) => [...frame].map((row) => row.time))).toEqual([
      2 * minute,
      3 * minute,
      4 * minute,
    ]);
  });

  it("polls exchanges without watchOHLCV", async () => {
    const exchange = fake("kraken", {
      candles: [candle(minute)],
      watch: false,
    });
    const options: CcxtOptions = { pollIntervalMs: 5 };
    const data = await withExchanges([exchange], (pool) =>
      Effect.gen(function* () {
        const retired = yield* Deferred.make<void>();
        const updates = yield* streamBars(pool, query, retired, options);
        return yield* updates.pipe(Stream.take(2), Stream.runCollect);
      }),
    );
    expect(data.map((frame) => frame.get(0)?.time)).toEqual([minute, minute]);
  });

  it("fails the stream when the watch cannot reconnect", async () => {
    const exchange = fake("kraken");
    exchange.watchOHLCV = () => Promise.reject(new NetworkError("closed"));
    const error = await withExchanges(
      [exchange],
      (pool) =>
        Effect.gen(function* () {
          const updates = yield* streamBars(
            pool,
            query,
            yield* Deferred.make<void>(),
            {},
          );
          return yield* Effect.flip(Stream.runDrain(updates));
        }),
      { watchRetries: 2, watchRetryMs: 1 },
    );
    expect(error.reason).toMatchObject({
      _tag: "Dataset.StreamInterrupted",
      kind: "disconnected",
    });
  });
});

describe("CCXT order flow", () => {
  const second = 1000;
  const trade = (time: number, id: string, side = "buy", amount = 1): Trade =>
    ({ timestamp: time, id, side, amount, price: 100 }) as unknown as Trade;
  // Two trades per second, so page edges split trades sharing a millisecond.
  const tape = Array.from({ length: 3000 }, (_, i) =>
    trade(
      1_000_000 + Math.floor(i / 2) * second,
      `t${i}`,
      i % 3 ? "buy" : "sell",
    ),
  );
  const query = { exchange: "kraken", symbol: "BTC/USDT" };
  const ids = (frame: { column(name: "id"): readonly (string | null)[] }) =>
    frame.column("id");

  it("reads recent trades back in whole windows, unbroken up to the newest", async () => {
    const exchange = fake("kraken", { trades: tape });
    const frame = await withExchanges([exchange], (pool) =>
      selectTrades(pool, { ...query, time: {}, count: 1600 }, {}),
    );
    // The newest 1600 trades, oldest first, each exactly once.
    expect(ids(frame)).toEqual(tape.slice(-1600).map((t) => t.id));
    expect(exchange.tradeCalls[0]).toEqual({ since: undefined, limit: 500 });
  });

  it("stops reaching back when an exchange ignores since, and at the page budget", async () => {
    const ignoring = fake("kraken", { trades: tape, ignoreTradesSince: true });
    const recent = await withExchanges([ignoring], (pool) =>
      selectTrades(pool, { ...query, time: {}, count: 3000 }, {}),
    );
    // Only the newest page: older windows return nothing older.
    expect(ids(recent)).toEqual(tape.slice(-500).map((t) => t.id));
    const budgeted = fake("kraken", { trades: tape });
    const limited = await withExchanges([budgeted], (pool) =>
      selectTrades(
        pool,
        { ...query, time: {}, count: 3000 },
        {
          tradesHistoryPages: 2,
        },
      ),
    );
    expect(budgeted.tradeCalls).toHaveLength(2);
    // Still unbroken: whatever it returns ends at the newest trade.
    expect(ids(limited).at(-1)).toBe(tape.at(-1)!.id);
    const all = ids(limited);
    expect(all).toEqual(tape.slice(-all.length).map((t) => t.id));
  });

  it("delivers live trades once, across a reconnect backfill", async () => {
    const exchange = fake("kraken", { trades: tape.slice(0, 4) });
    const watch = exchange.watchTrades.bind(exchange);
    let drops = 1;
    let reads = 0;
    exchange.watchTrades = (symbol) => {
      reads += 1;
      if (reads === 2 && drops-- > 0)
        return Promise.reject(new NetworkError("closed"));
      return watch(symbol);
    };
    const data = await withExchanges(
      [exchange],
      (pool) =>
        Effect.gen(function* () {
          const updates = yield* streamTrades(
            pool,
            query,
            yield* Deferred.make<void>(),
            {},
          );
          const pull = yield* frames(updates);
          exchange.pushTrades(tape.slice(0, 2));
          const first = yield* pull;
          // The reconnect backfills t1 again (same millisecond as t0) and t2, t3.
          exchange.pushTrades([tape[3]!, tape[4]!]);
          return [first, yield* pull, yield* pull];
        }),
      { watchRetryMs: 1 },
    );
    expect(data.flatMap((frame) => ids(frame))).toEqual([
      "t0",
      "t1",
      "t2",
      "t3",
      "t4",
    ]);
    expect(exchange.tradeCalls.at(-1)).toEqual({
      since: tape[1]!.timestamp,
      limit: 500,
    });
  });

  it("samples a live book: the newest one per period, best levels first", async () => {
    const book = (bid: number): OrderBook =>
      ({
        bids: [
          [bid, 1],
          [bid - 1, 2],
          [bid - 2, 3],
        ],
        asks: [
          [bid + 1, 1],
          [bid + 2, 2],
        ],
        timestamp: 5,
      }) as unknown as OrderBook;
    const exchange = fake("kraken", { book: book(99) });
    const [snapshot, live] = await withExchanges([exchange], (pool) =>
      Effect.gen(function* () {
        const [first] = yield* selectBook(pool, {
          ...query,
          depth: 2,
          count: 1,
        });
        const books = yield* streamBook(
          pool,
          { ...query, depth: 2 },
          yield* Deferred.make<void>(),
          { bookIntervalMs: 20 },
        );
        const pull = yield* frames(books);
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 5)));
        exchange.pushBook(book(100));
        exchange.pushBook(book(101));
        exchange.pushBook(book(102));
        const sampled = yield* pull;
        return [first!, sampled];
      }),
    );
    expect(snapshot.bids).toEqual([
      [99, 1],
      [98, 2],
    ]);
    expect(live.bids[0]).toEqual([102, 1]);
    expect(live.asks).toHaveLength(2);
  });

  it("passes on only trades newer than a live snapshot", async () => {
    const frameOf = (rows: readonly Trade[], asOf = 0) =>
      ccxtTrades.frame.create(
        {
          labels: {},
          rows: rows.map((t) => ({
            time: t.timestamp!,
            price: t.price!,
            amount: t.amount!,
            side: t.side!,
            id: t.id!,
            asOf,
          })),
        },
        { allowDuplicateTimes: true },
      );
    const dataset = {
      select: () => Effect.succeed(frameOf(tape.slice(0, 4))),
      stream: () =>
        Effect.succeed(
          Stream.fromIterable([
            // t3 shares t2's second and is already in the snapshot; t4 is new.
            frameOf([tape[2]!, tape[3]!, tape[4]!]),
            frameOf([tape[1]!]),
            frameOf([tape[5]!]),
          ]),
        ),
    } as unknown as Dataset<typeof ccxtTrades>;
    const source = ccxtTradesSource(dataset, ProviderId.make("ccxt"));
    const [snapshot, updates] = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const session = yield* source.observe({
            provider: ProviderId.make("ccxt"),
            listing: { symbol: "BTC/USD", venue: "kraken", currency: "USD" },
            to: "now",
          });
          return [
            session.snapshot,
            yield* Stream.runCollect(session.updates!),
          ] as const;
        }),
      ),
    );
    expect(ids(snapshot.data)).toEqual(["t0", "t1", "t2", "t3"]);
    expect(updates.flatMap((frame) => ids(frame))).toEqual(["t4", "t5"]);
    expect(snapshot.to).toBeGreaterThan(tape[3]!.timestamp!);
  });
});

describe("CCXT Feed", () => {
  it("advertises the resolutions each exchange serves", async () => {
    const feed = ccxtBarsFeed(
      {} as Dataset<typeof ccxtBars>,
      ProviderId.make("ccxt"),
    );
    const capabilities = (venue?: string) =>
      Effect.runPromise(
        feed.getCapabilities({
          listing: {
            symbol: "BTC/USD",
            currency: "USD",
            ...(venue && { venue }),
          },
        } as never),
      );
    // Coinbase serves no 4h, weekly or monthly candles.
    expect((await capabilities("coinbase")).map((c) => c.resolution)).toEqual([
      "1m",
      "5m",
      "15m",
      "30m",
      "1h",
      "1d",
    ]);
    expect(await capabilities("nowhere")).toEqual([]);
    expect(await capabilities()).toEqual([]);
  });
  it("only moves forward, so Tea never sees an earlier bar or a closed bar revised", async () => {
    const now = Math.floor(Date.now() / minute) * minute;
    const bar = (
      time: number,
      close: number,
      final: boolean,
      asOf: number,
    ) => ({
      time,
      open: close,
      high: close,
      low: close,
      close,
      volume: 1,
      final,
      asOf,
    });
    const rows = [
      bar(now - 2 * minute, 1, true, now - minute),
      bar(now - minute, 2, false, now - minute),
    ];
    const frameOf = (
      rows: Parameters<typeof ccxtBars.frame.create>[0]["rows"],
    ) => ccxtBars.frame.create({ labels: {}, rows });
    const dataset = {
      select: (query: { time: { from?: number; to?: number } }) =>
        Effect.succeed(
          frameOf(
            rows.filter(
              (row) =>
                (query.time.from === undefined ||
                  row.time >= query.time.from) &&
                row.time < (query.time.to ?? Infinity),
            ),
          ),
        ),
      stream: () =>
        Effect.succeed(
          Stream.fromIterable([
            // A revision of a closed bar, even a newer one: dropped.
            frameOf([bar(now - 2 * minute, 9, true, now)]),
            // A newer observation of the open bar: kept.
            frameOf([bar(now - minute, 3, false, now)]),
            // The next bar opens: kept.
            frameOf([bar(now, 4, false, now + 1)]),
            // A late REST bridge of the previous bar, then the current one:
            // the earlier bar is dropped, the current one kept.
            frameOf([
              bar(now - minute, 5, true, now + 2),
              bar(now, 6, false, now + 2),
            ]),
          ]),
        ),
    } as unknown as Dataset<typeof ccxtBars>;
    const feed = ccxtBarsFeed(dataset, ProviderId.make("ccxt"));
    const updates = await Effect.runPromise(
      Effect.scoped(
        feed
          .observe({
            provider: ProviderId.make("ccxt"),
            listing: { symbol: "BTC/USD", venue: "kraken", currency: "USD" },
            resolution: "1m",
            session: "24h",
            adjustment: "raw",
            from: now - 10 * minute,
            to: "now",
            countBack: 0,
          })
          .pipe(Effect.flatMap(({ updates }) => Stream.runCollect(updates!))),
      ),
    );
    expect(
      updates.flatMap((frame) =>
        [...frame].map((row) => [row.time, row.close]),
      ),
    ).toEqual([
      [now - minute, 3],
      [now, 4],
      [now, 6],
    ]);
  });
});

describe("CCXT Provider", () => {
  it("publishes ready Datasets and closes its exchanges when the activation ends", async () => {
    // A backward read starts at now, so the candles are recent.
    const recent = Math.floor(Date.now() / minute) * minute - 5 * minute;
    const exchange = fake("kraken", {
      candles: [candle(recent), candle(recent + minute)],
    });
    const layer = CcxtProvider.makeLayer({
      exchanges: ["kraken"],
      create: () => exchange,
    }).pipe(
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
      Layer.provide(Layer.succeed(ConfigProviderUpdates, () => Stream.empty)),
    );
    const [rows, hits] = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const provider = yield* CcxtProvider;
          const ready = yield* Deferred.make<readonly Dataset[]>();
          const watcher = yield* provider.watch().pipe(
            Stream.filter((datasets) => datasets.length > 0),
            Stream.runForEach((datasets) => Deferred.succeed(ready, datasets)),
            Effect.forkScoped,
          );
          const datasets = yield* Deferred.await(ready);
          const bars = datasets.find(
            (dataset) => dataset.definition === ccxtBars,
          ) as Dataset<typeof ccxtBars>;
          const markets = datasets.find(
            (dataset) => dataset.definition === ccxtMarkets,
          ) as Dataset<typeof ccxtMarkets>;
          const result = yield* Effect.all([
            bars.select({
              exchange: "kraken",
              symbol: "BTC/USDT",
              timeframe: "1m",
              time: {},
              count: 2,
            }),
            markets.search({ query: "BTC" }),
          ]);
          expect(exchange.closed).toBe(false);
          yield* Fiber.interrupt(watcher);
          return result;
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(rows.numRows).toBe(2);
    expect(hits.map((row) => row.symbol)).toEqual(["BTC/USDT"]);
    expect(exchange.closed).toBe(true);
  });

  it("stays disabled when providers.ccxt.enabled is false", async () => {
    const layer = CcxtProvider.makeLayer({
      exchanges: ["kraken"],
      create: () => {
        throw new Error("a disabled provider creates no exchange");
      },
    }).pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            providers: { ccxt: { enabled: false } },
          }),
        ),
      ),
      Layer.provide(Layer.succeed(ConfigProviderUpdates, () => Stream.empty)),
    );
    const first = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const provider = yield* CcxtProvider;
          return yield* provider
            .watch()
            .pipe(Stream.take(1), Stream.runCollect);
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(first).toEqual([[]]);
  });
});
