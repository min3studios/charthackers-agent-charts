// Purpose: Follow live trades and order books for widgets, with bounded memory and render rates.
import type {
  OrderBookRequest,
  TradesRequest,
  ClientFailure,
  FeedError,
  OrderBook,
  OrderFlowCapabilities,
} from "@openchart/feed";
import type { ProviderListing } from "@openchart/market";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  useObservable,
  useObservableCallback,
  useObservableState,
} from "observable-hooks";
import {
  EMPTY,
  asyncScheduler,
  catchError,
  concat,
  defer,
  distinctUntilChanged,
  map,
  of,
  retry as retryObservation,
  startWith,
  switchMap,
  throttleTime,
  throwError,
  timer,
  type Observable,
} from "rxjs";

import {
  sameOrderBookRequest,
  sameTradesRequest,
} from "@openchart/app/lib/feed/contracts";
import { feedError } from "@openchart/app/lib/feed/transport";

import type { QueryOptions } from "./use-bars";
import { useDatafeed, useFeedVersion } from "./use-datafeed";

/** One public trade. `side` is the taker's: `buy` lifted an ask, `sell` hit a bid. */
export interface Trade {
  /** Unix milliseconds. */
  readonly time: number;
  readonly price: number;
  /** Base units. */
  readonly amount: number;
  readonly side: "buy" | "sell" | "unknown";
  readonly id: string;
}

/** A live trades view: newest trade last. */
export interface UseTradesResult {
  /** `idle` until a request is given. */
  readonly status: "idle" | "loading" | "ready" | "error";
  /** Up to `keep` most recent trades, oldest first; a new array per publish. */
  readonly trades: readonly Trade[];
  /** From this time on, `trades` is complete; earlier trades were unavailable or dropped. */
  readonly coveredFrom: number | undefined;
  readonly error?: FeedError | ClientFailure;
  /** Reopen after a failure. */
  readonly retry: () => void;
}

/** Options for {@link useTrades}. */
export interface UseTradesOptions {
  /** Most trades kept in memory; older ones drop off. Defaults to 20,000. */
  readonly keep?: number;
  /** Least time between published views. Defaults to 250 ms. */
  readonly throttleMs?: number;
}

/** A live order-book view. */
export interface UseOrderBookResult {
  readonly status: "idle" | "loading" | "ready" | "error";
  /** The newest book: bids best (highest) first, asks best (lowest) first. */
  readonly book: OrderBook | undefined;
  readonly error?: FeedError | ClientFailure;
  readonly retry: () => void;
}

/** Reopen live requests after retryable failures, backing off to 30 s. */
function retrying<A>(source: () => Observable<A>, live: boolean) {
  let failures = 0;
  return defer(source).pipe(
    map((value) => {
      failures = 0;
      return value;
    }),
    retryObservation({
      delay: (error: FeedError | ClientFailure) =>
        live && error.isRetryable
          ? timer(Math.min(1000 * 2 ** Math.min(failures++, 5), 30_000))
          : EMPTY,
    }),
  );
}

/**
 * Follow a listing's trades: the recent ones, then live ones for `to: "now"`.
 * Trades accumulate in one bounded buffer (see {@link UseTradesOptions.keep})
 * and publish at most every `throttleMs`, so busy markets never re-render on
 * every trade. Pass `undefined` to stay idle. A changed request or unmount
 * closes the channel; retryable live failures reopen it with backoff.
 * `coveredFrom` marks where data is complete: exchanges keep little trade
 * history, so trades usually start shortly before the request.
 * @example
 * const symbol = useSymbol();
 * const { trades } = useTrades(symbol && { ...symbol, to: "now", limit: 1000 });
 */
export function useTrades(
  request: TradesRequest | undefined,
  options: UseTradesOptions = {},
): UseTradesResult {
  const client = useDatafeed();
  const keep = options.keep ?? 20_000;
  const throttleMs = options.throttleMs ?? 250;
  const [retry, retries$] = useObservableCallback();
  const idle: UseTradesResult = {
    status: "idle",
    trades: [],
    coveredFrom: undefined,
    retry,
  };
  const state$ = useObservable(
    (inputs$) =>
      inputs$.pipe(
        distinctUntilChanged(
          ([oldClient, oldRequest, oldKeep], [client, request, keep]) =>
            oldClient === client &&
            oldKeep === keep &&
            (oldRequest === request ||
              (oldRequest !== undefined &&
                request !== undefined &&
                sameTradesRequest(oldRequest, request))),
        ),
        switchMap(([client, request, keep, throttleMs, retries$, retry]) => {
          if (!request) return of({ ...idle, retry });
          return retries$.pipe(
            startWith(undefined),
            switchMap(() =>
              retrying(() => {
                const buffer: Trade[] = [];
                let coveredFrom: number | undefined;
                return client.orderFlow.trades(request).pipe(
                  map((message) => {
                    const frame =
                      message.type === "snapshot"
                        ? message.snapshot.data
                        : message.data;
                    for (const row of frame) {
                      // Sources never send gaps in trades; skip rather than invent one.
                      if (
                        row.price === null ||
                        row.amount === null ||
                        row.id === null
                      )
                        continue;
                      const side = row.side;
                      buffer.push({
                        time: row.time,
                        price: row.price,
                        amount: row.amount,
                        side:
                          side === "buy" || side === "sell" ? side : "unknown",
                        id: row.id,
                      });
                    }
                    if (message.type === "snapshot")
                      coveredFrom = buffer[0]?.time ?? message.snapshot.to;
                    if (buffer.length > keep) {
                      buffer.splice(0, buffer.length - keep);
                      coveredFrom = buffer[0]!.time;
                    }
                    return coveredFrom;
                  }),
                  throttleTime(throttleMs, asyncScheduler, {
                    leading: true,
                    trailing: true,
                  }),
                  map((covered): UseTradesResult => ({
                    status: "ready",
                    trades: buffer.slice(),
                    coveredFrom: covered,
                    retry,
                  })),
                  catchError((error) => {
                    const failure = feedError(error);
                    return concat(
                      of<UseTradesResult>({
                        status: "error",
                        trades: buffer.slice(),
                        coveredFrom,
                        error: failure,
                        retry,
                      }),
                      throwError(() => failure),
                    );
                  }),
                );
              }, request.to === "now"),
            ),
            startWith<UseTradesResult>({
              status: "loading",
              trades: [],
              coveredFrom: undefined,
              retry,
            }),
          );
        }),
      ),
    [client, request, keep, throttleMs, retries$, retry],
  );
  return useObservableState(state$, idle);
}

/**
 * Follow the top of a listing's order book: one snapshot, then, for `live`,
 * newer whole books (a few per second at most). Pass `undefined` to stay
 * idle. Exchanges keep no book history, so a heatmap builds from when the
 * widget opens. A changed request or unmount closes the channel; retryable
 * live failures reopen it with backoff.
 * @example
 * const symbol = useSymbol();
 * const { book } = useOrderBook(symbol && { ...symbol, depth: 50, live: true });
 */
export function useOrderBook(
  request: OrderBookRequest | undefined,
): UseOrderBookResult {
  const client = useDatafeed();
  const [retry, retries$] = useObservableCallback();
  const idle: UseOrderBookResult = { status: "idle", book: undefined, retry };
  const state$ = useObservable(
    (inputs$) =>
      inputs$.pipe(
        distinctUntilChanged(
          ([oldClient, oldRequest], [client, request]) =>
            oldClient === client &&
            (oldRequest === request ||
              (oldRequest !== undefined &&
                request !== undefined &&
                sameOrderBookRequest(oldRequest, request))),
        ),
        switchMap(([client, request, retries$, retry]) => {
          if (!request) return of({ ...idle, retry });
          let latest: OrderBook | undefined;
          return retries$.pipe(
            startWith(undefined),
            switchMap(() =>
              retrying(
                () =>
                  client.orderFlow.book(request).pipe(
                    map((book): UseOrderBookResult => {
                      latest = book;
                      return { status: "ready", book, retry };
                    }),
                    catchError((error) => {
                      const failure = feedError(error);
                      return concat(
                        of<UseOrderBookResult>({
                          status: "error",
                          book: latest,
                          error: failure,
                          retry,
                        }),
                        throwError(() => failure),
                      );
                    }),
                  ),
                request.live,
              ),
            ),
            startWith<UseOrderBookResult>({
              status: "loading",
              book: latest,
              retry,
            }),
          );
        }),
      ),
    [client, request, retries$, retry],
  );
  return useObservableState(state$, idle);
}

/** Query which order-flow data this listing's source serves; re-read per Feed version.
 * @example const caps = useOrderFlowCapabilities(symbol); if (caps.data?.trades) ...
 */
export function useOrderFlowCapabilities(
  request: ProviderListing | undefined,
  options: QueryOptions = {},
) {
  const client = useDatafeed();
  const version = useFeedVersion();
  return useQuery(
    queryOptions<OrderFlowCapabilities, FeedError | ClientFailure>({
      queryKey: [version, "orderflow", "capabilities", request],
      queryFn: () => client.orderFlow.getCapabilities(request!),
      enabled:
        version !== undefined &&
        request !== undefined &&
        options.enabled !== false,
      meta: options.silent ? { silent: true } : undefined,
    }),
  );
}
