// Purpose: Provision order-flow sources by native provider identity.
import { Effect } from "effect";
import type { ProviderId } from "@openchart/market";
import type { Dataset } from "@openchart/server/data";
import { providerFeeds } from "@openchart/server/data/providers";
import { isRetiredProvider } from "@openchart/server/data";
import {
  adaptDataset,
  type DatasetAdapter,
} from "@openchart/server/feed/adapter";
import { unavailable } from "@openchart/server/feed/errors";
import type {
  IOrderFlowFeedService,
  OrderBookSource,
  TradesSource,
} from "./service";

type Bound<S> = DatasetAdapter<{
  readonly provider: ProviderId;
  readonly feed: S;
}>;

/** One provider's source per kind; a second binding is a wiring defect. */
function route<S>(
  adapters: readonly (Bound<S> | undefined)[],
  datasets: readonly Dataset[],
  kind: string,
): Map<ProviderId, S> {
  const routes = new Map<ProviderId, S>();
  for (const dataset of datasets) {
    const source = adaptDataset(adapters, dataset);
    if (!source) continue;
    if (routes.has(source.provider))
      throw new Error(
        `More than one ${kind} Dataset routes provider ${source.provider}.`,
      );
    routes.set(source.provider, source.feed);
  }
  return routes;
}

/** Build provider routing for trades and order books; no request falls back
 * to another provider. Construction acquires no resources; sessions belong to
 * their caller's Scope. Live requests without updates are wiring defects.
 * @example const service = yield* provisionOrderFlow(datasets);
 */
export function provisionOrderFlow(
  datasets: readonly Dataset[],
): Effect.Effect<IOrderFlowFeedService> {
  return Effect.sync(() => {
    const trades = route<TradesSource>(
      providerFeeds.map((feeds) => feeds.trades),
      datasets,
      "trades",
    );
    const books = route<OrderBookSource>(
      providerFeeds.map((feeds) => feeds.orderBook),
      datasets,
      "order book",
    );
    return {
      getCapabilities: ({ provider, listing }) =>
        isRetiredProvider(provider)
          ? Effect.fail(unavailable(provider))
          : Effect.succeed({
              trades: trades.get(provider)?.supports(listing) ?? false,
              orderBook: books.get(provider)?.supports(listing) ?? false,
            }),
      trades: (request) => {
        const source = trades.get(request.provider);
        if (!source) return Effect.fail(unavailable(request.provider));
        return source
          .observe(request)
          .pipe(
            Effect.tap((session) =>
              request.to === "now" && !session.updates
                ? Effect.die(
                    new Error(
                      "Trades source declared live but returned no updates.",
                    ),
                  )
                : Effect.void,
            ),
          );
      },
      book: (request) => {
        const source = books.get(request.provider);
        if (!source) return Effect.fail(unavailable(request.provider));
        return source
          .observe(request)
          .pipe(
            Effect.tap((session) =>
              request.live && !session.updates
                ? Effect.die(
                    new Error(
                      "Order book source declared live but returned no updates.",
                    ),
                  )
                : Effect.void,
            ),
          );
      },
    } satisfies IOrderFlowFeedService;
  });
}
