// Purpose: Own CCXT exchange instances, their lifetimes, saved markets and request limits.
import { join } from "node:path";
import { exchanges as restExchanges, pro } from "ccxt";
import type { Market, OHLCV, OrderBook, Trade } from "ccxt";
import { Clock, Effect, Fiber, Schema, Semaphore, type Scope } from "effect";
import { DatasetFailure, DatasetReasons } from "@openchart/server/data/dataset";
import { ccxtError } from "./errors";
import { readSaved, saveAtomically } from "./saved";
import { defaultExchanges } from "./config";

/**
 * The part of a CCXT exchange this Provider uses. `ccxt.pro` instances satisfy
 * it structurally; tests inject fakes. CCXT promises cannot be aborted, so an
 * interrupted call is abandoned and its result discarded.
 */
export interface CcxtExchange {
  readonly id: string;
  readonly has: Readonly<Record<string, boolean | "emulated" | undefined>>;
  readonly timeframes?: Readonly<Record<string, number | string>> | undefined;
  /** CCXT's per-market-type request metadata, such as `spot.fetchOHLCV.limit`. */
  readonly features?: unknown;
  /** CCXT's currencies after a market load; saved with the markets. */
  readonly currencies?: unknown;
  loadMarkets(reload?: boolean): Promise<Readonly<Record<string, Market>>>;
  /** Install markets without I/O, as CCXT's loadMarkets does after a fetch. */
  setMarkets(
    markets: Readonly<Record<string, Market>>,
    currencies?: unknown,
  ): unknown;
  fetchOHLCV(
    symbol: string,
    timeframe?: string,
    since?: number,
    limit?: number,
  ): Promise<OHLCV[]>;
  watchOHLCV(symbol: string, timeframe?: string): Promise<OHLCV[]>;
  unWatchOHLCV?(symbol: string, timeframe?: string): Promise<unknown>;
  fetchTrades(symbol: string, since?: number, limit?: number): Promise<Trade[]>;
  /** New public trades since the previous call on this subscription. */
  watchTrades(symbol: string): Promise<Trade[]>;
  unWatchTrades?(symbol: string): Promise<unknown>;
  fetchOrderBook(symbol: string, limit?: number): Promise<OrderBook>;
  /** The whole maintained book after its next change. */
  watchOrderBook(symbol: string): Promise<OrderBook>;
  unWatchOrderBook?(symbol: string): Promise<unknown>;
  close(): Promise<unknown>;
}

/** Injectable I/O and the exchange set owned by this Provider. */
export interface CcxtOptions {
  /** CCXT exchange ids to list and chart; defaults to {@link defaultExchanges}. */
  readonly exchanges?: readonly string[];
  /** Construct one exchange; defaults to {@link createExchange}. */
  readonly create?: (id: string) => CcxtExchange;
  readonly bufferCapacity?: number;
  /** Where market catalogs and exchange markets persist; defaults to the
   * profile's `cache/ccxt/`, or no persistence without a profile.
   */
  readonly catalogDirectory?: string;
  /** Poll period for exchanges without `watchOHLCV`; defaults to 10 seconds. */
  readonly pollIntervalMs?: number;
  /** How long a candle watch outlives its last listener; defaults to 30 seconds. */
  readonly watchLingerMs?: number;
  /** Reconnect attempts after a dropped candle watch; defaults to 5. */
  readonly watchRetries?: number;
  /** First reconnect delay, doubling per attempt; defaults to 500 ms. */
  readonly watchRetryMs?: number;
  /** REST pages one trades history read may spend; defaults to 8. */
  readonly tradesHistoryPages?: number;
  /** Least time between order-book snapshots a stream delivers; defaults to 500 ms. */
  readonly bookIntervalMs?: number;
}

/** One shared candle watch: an exchange, unified symbol and CCXT timeframe.
 * `backfillLimit` is the REST page that fills candles missed while reconnecting.
 */
export interface CandleWatch {
  readonly exchange: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly backfillLimit: number;
}

/** One reader of a {@link CandleWatch}. `candles` receives every batch in
 * order and must handle its own failures; `fail` ends this reader.
 */
export interface CandleListener {
  readonly candles: (candles: readonly OHLCV[]) => Effect.Effect<void>;
  readonly fail: (failure: DatasetFailure) => void;
}

/** One shared trades watch. `backfillLimit` is the REST page that fills
 * trades missed while reconnecting.
 */
export interface TradeWatch {
  readonly exchange: string;
  readonly symbol: string;
  readonly backfillLimit: number;
}

/** One reader of a {@link TradeWatch}: each batch holds only trades not
 * delivered before, in exchange order. `fail` ends this reader.
 */
export interface TradeListener {
  readonly trades: (trades: readonly Trade[]) => Effect.Effect<void>;
  readonly fail: (failure: DatasetFailure) => void;
}

/** One shared order-book watch: the exchange's whole maintained book. */
export interface BookWatch {
  readonly exchange: string;
  readonly symbol: string;
}

/** One reader of a {@link BookWatch}: each call receives the current book. */
export interface BookListener {
  readonly book: (book: OrderBook) => Effect.Effect<void>;
  readonly fail: (failure: DatasetFailure) => void;
}

/** One activation's exchanges. Instances are created on first use and closed
 * with the activation Scope.
 */
export interface CcxtExchanges {
  /** Configured exchange ids, in configuration order. */
  readonly ids: readonly string[];
  /** Run one CCXT call; unknown exchanges are NotFound and CCXT errors map
   * through {@link ccxtError}.
   */
  readonly use: <A>(
    id: string,
    run: (exchange: CcxtExchange) => Promise<A>,
  ) => Effect.Effect<A, DatasetFailure>;
  /** The exchange's unified markets and when they were fetched. Markets in
   * memory or saved from an earlier run answer at once; a missing set loads
   * from the exchange (retried after a failure), and sets older than
   * {@link marketsTtl} refresh in the background without delaying requests.
   */
  readonly markets: (id: string) => Effect.Effect<CcxtMarkets, DatasetFailure>;
  /** The exchange instance, for long-lived subscriptions. */
  readonly get: (id: string) => Effect.Effect<CcxtExchange, DatasetFailure>;
  /** Listen to the one CCXT Pro candle watch shared by every reader of the
   * same exchange, symbol and timeframe, until the caller's Scope closes.
   * CCXT keeps one subscription per pair, so separate watches would steal
   * each other's updates and one reader's unsubscribe would fail the rest.
   * Dropped connections reconnect with backoff and backfill missed candles
   * from REST; listeners fail only when that cannot recover, as
   * `StreamInterrupted`. The subscription ends {@link CcxtOptions.watchLingerMs}
   * after its last listener leaves, so reloads and quick switches reuse it.
   * @example yield* exchanges.watchCandles(watch, { candles: offer, fail: end });
   */
  readonly watchCandles: (
    watch: CandleWatch,
    listener: CandleListener,
  ) => Effect.Effect<void, DatasetFailure, Scope.Scope>;
  /** Listen to the one shared trades watch per exchange and symbol, with the
   * same sharing, reconnect and linger rules as {@link watchCandles}.
   * A reconnect backfills from REST after the last delivered trade and drops
   * trades already delivered; a gap it cannot fill fails as `StreamInterrupted`.
   * @example yield* exchanges.watchTrades(watch, { trades: offer, fail: end });
   */
  readonly watchTrades: (
    watch: TradeWatch,
    listener: TradeListener,
  ) => Effect.Effect<void, DatasetFailure, Scope.Scope>;
  /** Listen to the one shared order-book watch per exchange and symbol, with
   * the same sharing, reconnect and linger rules as {@link watchCandles}.
   * Every update is the whole book, so a reconnect needs no backfill.
   * @example yield* exchanges.watchOrderBook(watch, { book: offer, fail: end });
   */
  readonly watchOrderBook: (
    watch: BookWatch,
    listener: BookListener,
  ) => Effect.Effect<void, DatasetFailure, Scope.Scope>;
}

/** One exchange's unified markets and the time they were fetched. */
export interface CcxtMarkets {
  readonly markets: Readonly<Record<string, Market>>;
  readonly at: number;
}

/** Markets change rarely; a running app picks up listings within this period. */
export const marketsTtl = 6 * 3_600_000;
/** A stale-markets refresh starts at most this often per exchange. */
const refreshRetryMs = 10 * 60_000;

type ExchangeClass = new (config: {
  readonly enableRateLimit: boolean;
}) => CcxtExchange;

function exchangeClass(id: string): ExchangeClass | undefined {
  // Prefer the pro class: it adds WebSocket methods to the same REST API.
  const classes = [pro, restExchanges] as unknown as readonly Readonly<
    Record<string, ExchangeClass | undefined>
  >[];
  for (const table of classes) if (Object.hasOwn(table, id)) return table[id];
  return undefined;
}

/** Construct a CCXT exchange with its built-in rate limiter. No I/O happens
 * until a method is called. Throws for an id CCXT does not know.
 * @example const exchange = createExchange("kraken");
 */
export function createExchange(id: string): CcxtExchange {
  const Exchange = exchangeClass(id);
  if (!Exchange) throw new Error(`CCXT has no exchange ${id}.`);
  return new Exchange({ enableRateLimit: true });
}

const described = new Map<string, CcxtExchange | null>();

/** Static CCXT metadata for an exchange id, from a memoized instance that
 * never performs I/O; undefined for ids CCXT does not know. Feed capabilities
 * use it before any activation.
 * @example describeExchange("kraken")?.timeframes;
 */
export function describeExchange(
  id: string,
): Pick<CcxtExchange, "has" | "timeframes" | "features"> | undefined {
  if (!described.has(id))
    described.set(id, exchangeClass(id) ? createExchange(id) : null);
  return described.get(id) ?? undefined;
}

const unknownExchange = (id: string) =>
  new DatasetFailure(new DatasetReasons.NotFound(), {
    cause: `CCXT exchange ${id} is not configured.`,
  });

const SavedMarkets = Schema.Struct({
  version: Schema.Literal(1),
  savedAt: Schema.Finite.check(Schema.isInt()),
  markets: Schema.Record(Schema.String, Schema.Unknown),
  currencies: Schema.optional(Schema.Unknown),
});
const SavedMarketsJson = Schema.fromJsonString(SavedMarkets);

/** Build one activation's exchanges; closing the Scope closes every instance
 * created through it, ending their WebSocket subscriptions. With
 * `catalogDirectory`, each exchange's raw CCXT markets persist as
 * `<id>.markets.json` (written atomically), so a restart charts at once instead
 * of downloading markets again (seconds; about 20 for gate). Unreadable files
 * are ignored and replaced. Background refreshes fetch through a separate
 * instance, then install the result: CCXT would otherwise hold every request
 * on the live instance until its reload ends. Refresh failures are logged and
 * retried on a use at least 10 minutes later.
 * @example const exchanges = yield* makeExchanges({ exchanges: ["kraken"] });
 */
export const makeExchanges = Effect.fn("Ccxt.makeExchanges")(function* (
  options: CcxtOptions,
): Effect.fn.Return<CcxtExchanges, never, Scope.Scope> {
  const scope = yield* Effect.scope;
  const ids = [...new Set(options.exchanges ?? defaultExchanges)];
  const create = options.create ?? createExchange;
  const directory = options.catalogDirectory;
  const instances = new Map<string, CcxtExchange>();
  const loaded = new Map<string, CcxtMarkets>();
  const attempted = new Set<string>();
  // When each exchange's last refresh started; one per refreshRetryMs, so an
  // outage never turns every read into a markets download.
  const refreshStarted = new Map<string, number>();
  // Serializes each exchange's first restore or load.
  const firstLoads = new Map<string, Semaphore.Semaphore>();
  const firstLoad = (id: string) => {
    const existing = firstLoads.get(id);
    if (existing) return existing;
    const created = Semaphore.makeUnsafe(1);
    firstLoads.set(id, created);
    return created;
  };
  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      [...instances.values()],
      (exchange) =>
        Effect.tryPromise(() => exchange.close()).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("CCXT exchange did not close", cause),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    ),
  );
  const get = (id: string) =>
    Effect.suspend(() => {
      if (!ids.includes(id)) return Effect.fail(unknownExchange(id));
      const existing = instances.get(id);
      if (existing) return Effect.succeed(existing);
      return Effect.try({ try: () => create(id), catch: ccxtError }).pipe(
        Effect.tap((exchange) =>
          Effect.sync(() => instances.set(id, exchange)),
        ),
      );
    });
  const use = <A>(id: string, run: (exchange: CcxtExchange) => Promise<A>) =>
    get(id).pipe(
      Effect.flatMap((exchange) =>
        Effect.tryPromise({ try: () => run(exchange), catch: ccxtError }),
      ),
    );
  const file = (id: string) =>
    directory === undefined ? undefined : join(directory, `${id}.markets.json`);
  const save = (id: string, exchange: CcxtExchange, at: number) =>
    saveAtomically(
      file(id),
      {
        version: 1,
        savedAt: at,
        markets: loaded.get(id)!.markets,
        currencies: exchange.currencies,
      },
      "CCXT markets",
      { exchange: id },
    );
  /** Install saved markets into the instance; undefined when none are usable. */
  const restore = Effect.fn("Ccxt.restoreMarkets")(function* (id: string) {
    const saved = yield* readSaved(file(id), SavedMarketsJson);
    if (!saved || Object.keys(saved.markets).length === 0) return undefined;
    const markets = saved.markets as Readonly<Record<string, Market>>;
    const exchange = yield* get(id);
    const installed = yield* Effect.try({
      try: () => exchange.setMarkets(markets, saved.currencies),
      catch: ccxtError,
    }).pipe(Effect.option);
    if (installed._tag === "None") return undefined;
    const entry = { markets, at: saved.savedAt };
    loaded.set(id, entry);
    return entry;
  });
  const refresh = Effect.fn("Ccxt.refreshMarkets")(function* (id: string) {
    const now = yield* Clock.currentTimeMillis;
    const started = refreshStarted.get(id);
    if (started !== undefined && now - started < refreshRetryMs) return;
    refreshStarted.set(id, now);
    yield* Effect.acquireUseRelease(
      Effect.try({ try: () => create(id), catch: ccxtError }),
      (fresh) =>
        Effect.gen(function* () {
          const markets = yield* Effect.tryPromise({
            try: () => fresh.loadMarkets(true),
            catch: ccxtError,
          });
          const live = yield* get(id);
          if (live !== fresh)
            yield* Effect.try({
              try: () => live.setMarkets(markets, fresh.currencies),
              catch: ccxtError,
            });
          const at = yield* Clock.currentTimeMillis;
          loaded.set(id, { markets, at });
          yield* save(id, fresh, at);
        }),
      // A factory may hand back the live instance; never close that one here.
      (fresh) =>
        instances.get(id) === fresh
          ? Effect.void
          : Effect.tryPromise(() => fresh.close()).pipe(Effect.ignore),
    ).pipe(
      Effect.catch((failure) =>
        Effect.logWarning("CCXT markets refresh failed", {
          exchange: id,
          reason: failure.reason._tag,
        }),
      ),
      Effect.forkIn(scope),
    );
  });
  const initial = Effect.fn("Ccxt.initialMarkets")(function* (id: string) {
    const known = loaded.get(id) ?? (yield* restore(id));
    if (known) return known;
    // CCXT keeps returning a failed load unless asked to reload.
    const reload = attempted.has(id);
    attempted.add(id);
    const markets = yield* use(id, (exchange) => exchange.loadMarkets(reload));
    const at = yield* Clock.currentTimeMillis;
    loaded.set(id, { markets, at });
    yield* get(id).pipe(
      Effect.flatMap((exchange) => save(id, exchange, at)),
      Effect.forkIn(scope),
    );
    return loaded.get(id)!;
  });
  const markets = Effect.fn("Ccxt.markets")(function* (id: string) {
    if (!ids.includes(id)) return yield* Effect.fail(unknownExchange(id));
    const known =
      loaded.get(id) ??
      (yield* Semaphore.withPermit(firstLoad(id), initial(id)));
    if ((yield* Clock.currentTimeMillis) - known.at > marketsTtl)
      yield* refresh(id);
    return known;
  });
  const shared = makeShared(scope, get, options);
  return {
    ids,
    use,
    markets,
    get,
    watchCandles: (watch, listener) =>
      shared(candleSubscription(watch, use), {
        receive: listener.candles,
        fail: listener.fail,
      }),
    watchTrades: (watch, listener) =>
      shared(tradeSubscription(watch, use), {
        receive: listener.trades,
        fail: listener.fail,
      }),
    watchOrderBook: (watch, listener) =>
      shared(bookSubscription(watch), {
        receive: listener.book,
        fail: listener.fail,
      }),
  };
});

/** A dropped watch that did not recover: the reader must resynchronize. */
const disconnected = (cause: unknown) =>
  new DatasetFailure(
    new DatasetReasons.StreamInterrupted({ kind: "disconnected" }),
    { cause },
  );

/** Failures a reconnect can fix: network, unknown and rate limits. */
const recoverable = (failure: DatasetFailure) =>
  failure.reason._tag === "Dataset.Unavailable" ||
  failure.reason._tag === "Dataset.RateLimited";

/** One shared CCXT Pro subscription: its identity, one read and how it ends.
 * `read` returns the next update; after a reconnect (`resumed`) it may first
 * return what the dropped connection missed. Each item reaches every listener
 * in order.
 */
interface Subscription<T> {
  readonly key: string;
  readonly exchange: string;
  readonly read: (
    exchange: CcxtExchange,
    resumed: boolean,
  ) => Effect.Effect<readonly T[], DatasetFailure>;
  readonly unwatch: (exchange: CcxtExchange) => Promise<unknown> | undefined;
}

interface Listener<T> {
  readonly receive: (item: T) => Effect.Effect<void>;
  readonly fail: (failure: DatasetFailure) => void;
}

interface Hub<T> {
  readonly listeners: Set<Listener<T>>;
  producer?: Fiber.Fiber<void>;
  linger?: Fiber.Fiber<void>;
}

/** Candles for one pair; a reconnect backfills from the last candle seen and
 * fails when one REST page cannot reach the resumed stream.
 */
function candleSubscription(
  watch: CandleWatch,
  use: CcxtExchanges["use"],
): Subscription<readonly OHLCV[]> {
  const { symbol, timeframe } = watch;
  let last: number | undefined;
  return {
    key: JSON.stringify(["ohlcv", watch.exchange, symbol, timeframe]),
    exchange: watch.exchange,
    read: (exchange, resumed) =>
      Effect.gen(function* () {
        const candles = yield* Effect.tryPromise({
          try: () => exchange.watchOHLCV(symbol, timeframe),
          catch: ccxtError,
        });
        let missed: readonly OHLCV[] = [];
        if (resumed && last !== undefined) {
          const since = last;
          missed = yield* use(watch.exchange, (exchange) =>
            exchange.fetchOHLCV(symbol, timeframe, since, watch.backfillLimit),
          );
          const reached = missed[missed.length - 1]?.[0];
          const resumedAt = candles[0]?.[0];
          if (
            missed.length >= watch.backfillLimit &&
            (reached === undefined ||
              resumedAt === undefined ||
              reached < resumedAt)
          )
            return yield* Effect.fail(
              disconnected("The gap is longer than one backfill page."),
            );
        }
        const newest = candles[candles.length - 1]?.[0];
        if (newest !== undefined) last = Math.max(last ?? newest, newest);
        return missed.length > 0 ? [missed, candles] : [candles];
      }),
    unwatch: (exchange) => exchange.unWatchOHLCV?.(symbol, timeframe),
  };
}

/** A trade's identity for deduplication; exchanges without ids fall back to its contents. */
const tradeKey = (trade: Trade) =>
  trade.id ?? `${trade.timestamp}:${trade.price}:${trade.amount}:${trade.side}`;

/** Trades for one pair. Each batch holds only trades not delivered before; a
 * reconnect backfills from the last delivered trade's time and fails when one
 * REST page cannot reach the resumed stream or the exchange ignores `since`.
 */
function tradeSubscription(
  watch: TradeWatch,
  use: CcxtExchanges["use"],
): Subscription<readonly Trade[]> {
  const { symbol } = watch;
  // The newest delivered time and the trades delivered at exactly that time.
  let last: number | undefined;
  let atLast = new Set<string>();
  const fresh = (trades: readonly Trade[]) =>
    trades.filter((trade) => {
      const time = trade.timestamp;
      if (time === undefined) return true;
      const key = tradeKey(trade);
      if (
        last !== undefined &&
        (time < last || (time === last && atLast.has(key)))
      )
        return false;
      if (last === undefined || time > last) {
        last = time;
        atLast = new Set();
      }
      atLast.add(key);
      return true;
    });
  return {
    key: JSON.stringify(["trades", watch.exchange, symbol]),
    exchange: watch.exchange,
    read: (exchange, resumed) =>
      Effect.gen(function* () {
        const trades = yield* Effect.tryPromise({
          try: () => exchange.watchTrades(symbol),
          catch: ccxtError,
        });
        if (!resumed || last === undefined) return [fresh(trades)];
        const since = last;
        const missed = yield* use(watch.exchange, (exchange) =>
          exchange.fetchTrades(symbol, since, watch.backfillLimit),
        );
        const first = missed[0]?.timestamp;
        const reached = missed[missed.length - 1]?.timestamp;
        const resumedAt = trades[0]?.timestamp;
        if (
          missed.length >= watch.backfillLimit &&
          ((first !== undefined && first > since) ||
            reached === undefined ||
            resumedAt === undefined ||
            reached < resumedAt)
        )
          return yield* Effect.fail(
            disconnected("The gap is longer than one backfill page."),
          );
        return [fresh(missed), fresh(trades)];
      }),
    unwatch: (exchange) => exchange.unWatchTrades?.(symbol),
  };
}

/** The whole maintained book for one pair; each update replaces the last. */
function bookSubscription(watch: BookWatch): Subscription<OrderBook> {
  const { symbol } = watch;
  return {
    key: JSON.stringify(["book", watch.exchange, symbol]),
    exchange: watch.exchange,
    read: (exchange) =>
      Effect.tryPromise({
        try: () => exchange.watchOrderBook(symbol),
        catch: ccxtError,
      }).pipe(Effect.map((book) => [book])),
    unwatch: (exchange) => exchange.unWatchOrderBook?.(symbol),
  };
}

/** Shared CCXT Pro subscriptions for one activation: one producer per key,
 * reconnecting with backoff and lingering after its last listener; see
 * {@link CcxtExchanges.watchCandles}.
 */
function makeShared(
  scope: Scope.Scope,
  get: CcxtExchanges["get"],
  options: CcxtOptions,
) {
  const lingerMs = options.watchLingerMs ?? 30_000;
  const retries = options.watchRetries ?? 5;
  const retryMs = options.watchRetryMs ?? 500;
  const hubs = new Map<string, Hub<unknown>>();

  const produce = Effect.fn("Ccxt.watch")(function* <T>(
    exchange: CcxtExchange,
    subscription: Subscription<T>,
    hub: Hub<T>,
  ) {
    let attempt = 0;
    for (;;) {
      const result = yield* Effect.result(
        subscription.read(exchange, attempt > 0),
      );
      if (result._tag === "Failure") {
        const failure = result.failure;
        if (!recoverable(failure)) return yield* Effect.fail(failure);
        if (attempt >= retries)
          return yield* Effect.fail(disconnected(failure));
        yield* Effect.logDebug("CCXT watch reconnecting", {
          subscription: subscription.key,
          attempt,
        });
        yield* Effect.sleep(retryMs * 2 ** attempt);
        attempt += 1;
        continue;
      }
      attempt = 0;
      for (const item of result.success)
        yield* Effect.forEach([...hub.listeners], (l) => l.receive(item), {
          discard: true,
        });
    }
  });

  return <T>(
    subscription: Subscription<T>,
    listener: Listener<T>,
  ): Effect.Effect<void, DatasetFailure, Scope.Scope> => {
    const { key } = subscription;
    return Effect.acquireRelease(
      Effect.gen(function* () {
        const exchange = yield* get(subscription.exchange);
        let hub = hubs.get(key) as Hub<T> | undefined;
        if (hub?.linger) {
          // Waits for a stop already under way, which removes the hub only
          // after CCXT unsubscribed, so a new watch never races it.
          yield* Fiber.interrupt(hub.linger);
          hub.linger = undefined;
          hub = hubs.get(key) as Hub<T> | undefined;
        }
        if (hub) {
          hub.listeners.add(listener);
          return { hub, exchange };
        }
        const created: Hub<T> = { listeners: new Set([listener]) };
        hubs.set(key, created as Hub<unknown>);
        created.producer = yield* produce(exchange, subscription, created).pipe(
          Effect.catch((failure) =>
            Effect.sync(() => {
              if (hubs.get(key) === created) hubs.delete(key);
              for (const each of created.listeners) each.fail(failure);
            }),
          ),
          Effect.forkIn(scope),
        );
        return { hub: created, exchange };
      }),
      ({ hub, exchange }) =>
        Effect.gen(function* () {
          hub.listeners.delete(listener);
          // A failed hub has already left the map; its readers have ended.
          if (hub.listeners.size > 0 || hubs.get(key) !== hub) return;
          const stop = Effect.gen(function* () {
            // A hub that failed while lingering has left the map, and a newer
            // hub may already share this pair's subscription: leave it alone.
            if (hubs.get(key) !== hub) return;
            if (hub.producer) yield* Fiber.interrupt(hub.producer);
            yield* Effect.tryPromise(async () =>
              subscription.unwatch(exchange),
            ).pipe(Effect.ignore);
            if (hubs.get(key) === hub) hubs.delete(key);
          }).pipe(Effect.uninterruptible);
          hub.linger = yield* Effect.sleep(lingerMs).pipe(
            Effect.andThen(stop),
            Effect.forkIn(scope),
          );
        }),
    ).pipe(Effect.asVoid);
  };
}

/** The largest OHLCV page CCXT documents for this market type, or 100 when it
 * documents none. Exchanges reject or silently cap larger pages.
 * @example const limit = ohlcvPageLimit(exchange, market);
 */
export function ohlcvPageLimit(
  exchange: Pick<CcxtExchange, "features">,
  market: Market,
): number {
  const record = (value: unknown) =>
    typeof value === "object" && value !== null
      ? (value as Readonly<Record<string, unknown>>)
      : undefined;
  const byType = record(record(exchange.features)?.[market?.type ?? "spot"]);
  const scope =
    market?.contract === true
      ? (record(byType?.[market.inverse === true ? "inverse" : "linear"]) ??
        byType)
      : byType;
  const limit = record(scope?.fetchOHLCV)?.limit;
  return typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0
    ? limit
    : 100;
}
