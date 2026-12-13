// Purpose: Enumerate and search active CCXT unified markets across the configured exchanges.

import { join } from "node:path";
import { Clock, Effect, Fiber, Schema, type Scope } from "effect";
import type { Market } from "ccxt";
import {
  DatasetFailure,
  DatasetReasons,
  type RowOf,
  type SearchQuery,
  type SelectQuery,
} from "@openchart/server/data/dataset";
import type { ccxtMarkets } from "@openchart/server/data/providers/ccxt/datasets/definitions";
import { ccxtMarketsRow } from "@openchart/server/data/providers/ccxt/datasets/definitions/markets";
import {
  marketsTtl,
  type CcxtExchanges,
} from "@openchart/server/data/providers/ccxt/client";
import {
  readSaved,
  saveAtomically,
} from "@openchart/server/data/providers/ccxt/saved";

type Row = RowOf<typeof ccxtMarkets>;

const listedTypes: ReadonlySet<string> = new Set(["spot", "swap", "future"]);
const typeOrder: Readonly<Record<Row["type"], number>> = {
  spot: 0,
  swap: 1,
  future: 2,
};
const text = (value: unknown) =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** One CCXT market as a row; inactive, unlisted types and incomplete markets are omitted.
 * CCXT reports `active: undefined` when an exchange does not say, which stays listed.
 * @example const row = marketRow("kraken", markets["BTC/USD"]);
 */
export function marketRow(exchange: string, market: Market): Row | undefined {
  if (!market || market.active === false || !listedTypes.has(market.type))
    return undefined;
  const symbol = text(market.symbol);
  const id = text(market.id);
  const base = text(market.base);
  const quote = text(market.quote);
  if (!symbol || !id || !base || !quote) return undefined;
  const settle = text(market.settle);
  const expiry = market.expiry;
  return {
    exchange,
    symbol,
    id,
    base,
    quote,
    type: market.type as Row["type"],
    ...(settle ? { settle } : {}),
    ...(typeof expiry === "number" && Number.isSafeInteger(expiry)
      ? { expiry }
      : {}),
  };
}

/** Searches wait at most this long after an unlisted exchange's load started;
 * a slower exchange is skipped while its load continues, so a later search
 * includes it without waiting again.
 */
const searchWaitMs = 5000;

const SavedCatalog = Schema.Struct({
  version: Schema.Literal(1),
  savedAt: Schema.Finite.check(Schema.isInt()),
  rows: Schema.Array(ccxtMarketsRow),
});
const SavedCatalogJson = Schema.fromJsonString(SavedCatalog);

/** One activation's market rows per exchange: memory, then the saved file,
 * then the exchange. Saved and in-memory rows answer at once; rows older than
 * {@link marketsTtl} are refreshed in the background, so searches never wait
 * for an exchange that has been listed before.
 */
export interface MarketCatalog {
  /** The exchange's rows. An exchange never listed before loads first; with
   * `waitMs`, waiting ends that long after its load started (the load goes on).
   */
  readonly rows: (
    exchange: string,
    waitMs?: number,
  ) => Effect.Effect<readonly Row[], DatasetFailure>;
}

/** Build the catalog for one activation. With `directory`, each exchange's
 * rows persist as `<exchange>.json` (written atomically) and survive restarts;
 * unreadable files are ignored and replaced. Loads and refreshes run in the
 * caller's Scope, one at a time per exchange; their failures are logged.
 * @example const catalog = yield* makeMarketCatalog(exchanges, path.join(home, "cache", "ccxt"));
 */
export const makeMarketCatalog = Effect.fn("Ccxt.makeMarketCatalog")(function* (
  exchanges: CcxtExchanges,
  directory: string | undefined,
): Effect.fn.Return<MarketCatalog, never, Scope.Scope> {
  const scope = yield* Effect.scope;
  const memory = new Map<string, { rows: readonly Row[]; at: number }>();
  const file = (exchange: string) =>
    directory === undefined ? undefined : join(directory, `${exchange}.json`);
  const saved = (exchange: string) =>
    readSaved(file(exchange), SavedCatalogJson).pipe(
      Effect.map((saved) =>
        saved?.rows.every((row) => row.exchange === exchange)
          ? { rows: saved.rows, at: saved.savedAt }
          : undefined,
      ),
    );
  const save = (exchange: string, rows: readonly Row[], at: number) =>
    saveAtomically(
      file(exchange),
      { version: 1, savedAt: at, rows },
      "CCXT market catalog",
      { exchange },
    );
  const load = Effect.fn("Ccxt.loadMarkets")(function* (exchange: string) {
    // Rows are as old as the markets behind them, so stale saved markets
    // stay due for refresh until the exchange refresh lands.
    const { markets, at } = yield* exchanges.markets(exchange);
    // The same markets as last time: nothing to rebuild or save again.
    const known = memory.get(exchange);
    if (known?.at === at) return known.rows;
    const rows = Object.values(markets).flatMap((market) => {
      const row = marketRow(exchange, market);
      return row ? [row] : [];
    });
    memory.set(exchange, { rows, at });
    yield* save(exchange, rows, at);
    return rows;
  });
  // One detached load per exchange: a search that stops waiting never
  // cancels it, so slow exchanges still finish and save.
  const loads = new Map<
    string,
    {
      readonly fiber: Fiber.Fiber<readonly Row[], DatasetFailure>;
      readonly startedAt: number;
    }
  >();
  const start = Effect.fn("Ccxt.startCatalogLoad")(function* (
    exchange: string,
  ) {
    const running = loads.get(exchange);
    if (running) return running;
    const startedAt = yield* Clock.currentTimeMillis;
    const fiber = yield* load(exchange).pipe(
      Effect.tapError((failure) =>
        Effect.logWarning("CCXT market catalog load failed", {
          exchange,
          reason: failure.reason._tag,
        }),
      ),
      Effect.ensuring(Effect.sync(() => loads.delete(exchange))),
      Effect.forkIn(scope),
    );
    const entry = { fiber, startedAt };
    // A load that already finished has removed nothing yet; keep it only while running.
    if (fiber.pollUnsafe() === undefined) loads.set(exchange, entry);
    return entry;
  });
  const rows = Effect.fn("Ccxt.catalogRows")(function* (
    exchange: string,
    waitMs?: number,
  ) {
    if (!exchanges.ids.includes(exchange))
      return yield* Effect.fail(
        new DatasetFailure(new DatasetReasons.NotFound(), {
          cause: `CCXT exchange ${exchange} is not configured.`,
        }),
      );
    let known = memory.get(exchange);
    if (!known) {
      known = yield* saved(exchange);
      if (known) memory.set(exchange, known);
    }
    if (known) {
      if ((yield* Clock.currentTimeMillis) - known.at > marketsTtl)
        yield* start(exchange);
      return known.rows;
    }
    const { fiber, startedAt } = yield* start(exchange);
    if (waitMs === undefined) return yield* Fiber.join(fiber);
    const remaining = startedAt + waitMs - (yield* Clock.currentTimeMillis);
    const loading = new DatasetFailure(new DatasetReasons.Unavailable(), {
      cause: `${exchange} markets are still loading.`,
    });
    if (remaining <= 0) return yield* Effect.fail(loading);
    return yield* Fiber.join(fiber).pipe(
      Effect.timeoutOrElse({
        duration: remaining,
        orElse: () => Effect.fail(loading),
      }),
    );
  });
  return { rows };
});

/** Enumerate the complete active scope of one exchange, or of every configured
 * exchange when the key is omitted; any exchange failure fails the read so a
 * partial catalog never replaces a complete one.
 * @example yield* selectMarkets(exchanges, catalog, {exchange: 'kraken'});
 */
export const selectMarkets = Effect.fn("Ccxt.selectMarkets")(function* (
  exchanges: CcxtExchanges,
  catalog: MarketCatalog,
  query: SelectQuery<typeof ccxtMarkets>,
) {
  const scope = query.exchange === undefined ? exchanges.ids : [query.exchange];
  const rows = yield* Effect.forEach(
    scope,
    (exchange) => catalog.rows(exchange),
    { concurrency: "unbounded" },
  );
  return rows.flat().slice(0, query.count);
});

/** Comparable text: uppercase without the separators CCXT and exchanges use. */
const normalize = (value: string) =>
  value.toUpperCase().replace(/[/:\-_\s]/g, "");

/** Split `exchange:query` when the prefix names a configured exchange. */
function scoped(exchanges: CcxtExchanges, raw: string) {
  const separator = raw.indexOf(":");
  if (separator > 0) {
    const prefix = raw.slice(0, separator).trim().toLowerCase();
    if (exchanges.ids.includes(prefix))
      return { scope: [prefix], query: raw.slice(separator + 1) };
  }
  return { scope: exchanges.ids, query: raw };
}

/** Search active markets on every configured exchange, or on one named as
 * `kraken:BTC/USD`. Matching ignores case and separators, so `BTCUSDT` finds
 * `BTC/USDT`. Ranks: exact symbol, symbol prefix, exact base, base prefix,
 * then other matches; spot before swaps before dated futures. Answers come
 * from the {@link MarketCatalog}; an exchange that fails, or whose first
 * catalog load has run over 5 seconds, is logged and skipped; the search
 * fails only when all fail.
 * @example yield* searchMarkets(exchanges, catalog, {query: 'BTC', limit: 20});
 */
export const searchMarkets = Effect.fn("Ccxt.searchMarkets")(function* (
  exchanges: CcxtExchanges,
  catalog: MarketCatalog,
  query: SearchQuery,
) {
  const { scope, query: raw } = scoped(exchanges, query.query);
  const needle = normalize(raw);
  const results = yield* Effect.forEach(
    scope,
    (exchange) => Effect.result(catalog.rows(exchange, searchWaitMs)),
    { concurrency: "unbounded" },
  );
  const failures = results.flatMap((result) =>
    result._tag === "Failure" ? [result.failure] : [],
  );
  if (failures.length === results.length && failures.length > 0)
    return yield* Effect.fail(failures[0]!);
  if (failures.length > 0)
    yield* Effect.logWarning("CCXT search skipped failing exchanges", {
      failures: failures.map((failure) => failure.reason._tag),
    });
  const rank = (row: Row) => {
    const symbol = normalize(row.symbol);
    const base = normalize(row.base);
    if (symbol === needle) return 0;
    if (symbol.startsWith(needle)) return 1;
    if (base === needle) return 2;
    if (base.startsWith(needle)) return 3;
    return 4;
  };
  const matches = results.flatMap((result) =>
    result._tag === "Success"
      ? result.success.filter(
          (row) =>
            needle.length === 0 ||
            normalize(row.symbol).includes(needle) ||
            normalize(row.id).includes(needle),
        )
      : [],
  );
  const order = new Map(exchanges.ids.map((id, index) => [id, index]));
  matches.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      typeOrder[a.type] - typeOrder[b.type] ||
      order.get(a.exchange)! - order.get(b.exchange)! ||
      a.symbol.localeCompare(b.symbol),
  );
  return matches.slice(0, query.limit);
});
