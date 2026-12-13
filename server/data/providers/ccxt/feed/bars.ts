// Purpose: Own CCXT Bars capabilities and history/update adaptation.
import { Effect, Stream } from "effect";
import type { SelectResult } from "@openchart/server/data/dataset";
import {
  FeedReasons,
  type BarsCapabilities,
  type BarsRequest,
  type Resolution,
} from "@openchart/feed";
import type { Listing, ProviderId } from "@openchart/market";
import { takeRows } from "@openchart/timeseries";
import type { Dataset } from "@openchart/server/data/dataset";
import { datasetFailure, feedError } from "@openchart/server/feed/errors";
import type { IBarsFeedService } from "@openchart/server/feed/bar/service";
import { readBarsHistory } from "@openchart/server/feed/bar/history";
import {
  ccxtBars,
  type CcxtTimeframe,
} from "@openchart/server/data/providers/ccxt/datasets/definitions/bars";
import { describeExchange } from "@openchart/server/data/providers/ccxt/client";

/** Feed resolutions and their CCXT unified timeframes. */
const timeframes: Readonly<Record<Resolution, CcxtTimeframe>> = {
  "1s": "1s",
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1h",
  "4h": "4h",
  "1d": "1d",
  "1W": "1w",
  "1M": "1M",
};

/** Resolutions the listing's exchange serves, from CCXT's static metadata. */
function capabilities(listing: Listing): BarsCapabilities {
  const exchange = listing.venue ? describeExchange(listing.venue) : undefined;
  if (!exchange?.has.fetchOHLCV) return [];
  return (Object.keys(timeframes) as Resolution[])
    .filter((resolution) => exchange.timeframes?.[timeframes[resolution]])
    .map((resolution) => ({
      resolution,
      session: "24h",
      adjustment: "raw",
      modes: ["history", "live"],
    }));
}

/** Adapt exactly the CCXT Bars declaration, never a similarly shaped Dataset.
 * The listing's venue names the exchange. Failures name `providerId`.
 * @example const feed = ccxtBarsFeed(dataset, providerId);
 */
export function ccxtBarsFeed(
  dataset: Dataset<typeof ccxtBars>,
  providerId: ProviderId,
): IBarsFeedService {
  return {
    getCapabilities: (request) =>
      Effect.sync(() => capabilities(request.listing)),
    observe: Effect.fn("ccxtBarsFeed.observe")(function* (
      request: BarsRequest,
    ) {
      const exchange = request.listing.venue;
      if (
        !exchange ||
        request.session !== "24h" ||
        request.adjustment !== "raw" ||
        !capabilities(request.listing).some(
          (capability) => capability.resolution === request.resolution,
        )
      ) {
        return yield* Effect.fail(
          feedError(new FeedReasons.Unsupported({ provider: providerId })),
        );
      }
      const key = {
        exchange,
        symbol: request.listing.symbol,
        timeframe: timeframes[request.resolution],
      };
      // Subscribe before the snapshot so no update between them is lost.
      const updates =
        request.to === "now"
          ? yield* dataset
              .stream(key)
              .pipe(Effect.mapError(datasetFailure(providerId)))
          : undefined;
      const snapshot = yield* readBarsHistory(request, (bounds) =>
        dataset
          .select({
            ...key,
            time: { from: bounds.from, to: bounds.to },
            count: bounds.count,
          })
          .pipe(Effect.mapError(datasetFailure(providerId))),
      );
      if (!updates) return { snapshot };
      const version = (frame: SelectResult<typeof ccxtBars>, index: number) => {
        const row = frame.get(index)!;
        return { asOf: row.asOf!, final: row.final! };
      };
      // Only the newest bar can still change, so only its version is kept.
      const last = snapshot.data.numRows - 1;
      let newest =
        last >= 0
          ? {
              time: snapshot.data.get(last)!.time,
              ...version(snapshot.data, last),
            }
          : undefined;
      return {
        snapshot,
        updates: updates.pipe(
          Stream.mapError(datasetFailure(providerId)),
          Stream.map((frame) =>
            takeRows(
              frame,
              [...frame].flatMap(({ time }, index) => {
                // Bars only move forward: consumers such as Tea commit a bar
                // once a later one or its final row arrives, so revisions of
                // earlier bars (REST bridges, polls, late exchange
                // corrections) and of closed bars are dropped.
                if (time < snapshot.range.from) return [];
                if (newest !== undefined && time < newest.time) return [];
                const next = version(frame, index);
                // Rows carry full bucket state: an older observation, or any
                // row after the bucket closed, cannot change it.
                if (
                  newest?.time === time &&
                  (next.asOf <= newest.asOf || newest.final)
                )
                  return [];
                newest = { time, ...next };
                return [index];
              }),
            ),
          ),
          Stream.filter((frame) => frame.numRows > 0),
        ),
      };
    }),
  };
}
