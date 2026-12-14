// Purpose: Expose order-flow capabilities, recent public trades and an order-book snapshot to the Agent.

import { maxBookDepth } from "@openchart/feed";
import { ProviderListing } from "@openchart/market";
import * as Tool from "@openchart/server/agent/tool/tool";
import { Feed } from "@openchart/server/feed/service";
import { Clock, Effect, Schema, Struct } from "effect";

const maximumTrades = 1_000;
const strict = { parseOptions: { onExcessProperty: "error" } } as const;
const Capabilities = Schema.Struct({
  operation: Schema.Literal("capabilities"),
  ...ProviderListing.fields,
}).annotate(strict);
const Trades = Schema.Struct({
  operation: Schema.Literal("trades"),
  ...ProviderListing.fields,
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(maximumTrades),
  ),
}).annotate(strict);
const Book = Schema.Struct({
  operation: Schema.Literal("book"),
  ...ProviderListing.fields,
  depth: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(maxBookDepth),
  ),
}).annotate(strict);

/** An object envelope keeps the operation union compatible with native tool SDKs. */
export const Parameters = Schema.Struct({
  request: Schema.Union([Capabilities, Trades, Book]),
}).annotate(strict);

const round = (value: number) => Math.round(value * 1e8) / 1e8;

/**
 * Reads order-flow capabilities, the most recent public trades, or one
 * order-book snapshot after permission. Each read is finite: the scoped call
 * releases the source before returning. Feed failures and cancellation
 * propagate unchanged. Trades come back oldest first as
 * `[time, price, amount, side]` rows with buy/sell totals; the book as
 * `[price, amount]` levels, best first.
 * @example
 * const tool = yield* Tool.init(yield* OrderFlowDataTool);
 * yield* tool.execute({request: {
 *   operation: 'trades', provider: 'ccxt',
 *   listing: {symbol: 'BTC/USDT:USDT', venue: 'binance', currency: 'USDT'},
 *   limit: 200,
 * }}, context);
 */
export const OrderFlowDataTool = Tool.define(
  "orderflow_data",
  Effect.succeed({
    description: `Read order-flow data (public trades and order books) through Feed, to inspect a market before building an order-flow indicator or widget. Supply {request: {...}}. operation: 'capabilities' with provider and listing says whether trades and an order book are available. operation: 'trades' with provider, listing and limit (1–${maximumTrades}) returns the most recent trades, oldest first, as [time, price, amount, side] rows (side is the taker's: 'buy' lifted an ask, 'sell' hit a bid, 'unknown' when the exchange omits it), plus totals; coveredFrom is the first trade, before which nothing is known. operation: 'book' with provider, listing and depth (1–${maxBookDepth}) returns the current top of book: bids and asks as [price, amount], best first. Copy provider and listing from symbology_search or a saved chart. Exchanges keep little trade history and no order-book history, so this is a recent sample, not history. Times are epoch milliseconds. Source errors fail the call.`,
    parameters: Parameters,
    execute: Effect.fn("OrderFlowData.execute")(function* (
      { request }: typeof Parameters.Type,
      context: Tool.Context,
    ): Effect.fn.Return<Tool.ExecuteResult, unknown, Feed> {
      yield* context.ask({
        permission: "orderflow_data",
        patterns: [`${request.provider}:${request.listing.symbol}`],
        always: ["*"],
        metadata: request,
      });
      const { orderFlow } = yield* (yield* Feed).get();
      const identity = {
        provider: request.provider,
        listing: request.listing,
      };
      if (request.operation === "capabilities") {
        const capabilities = yield* orderFlow.getCapabilities(identity);
        return {
          title: `Order-flow capabilities: ${request.listing.symbol}`,
          metadata: {},
          output: {
            type: "json" as const,
            value: { ...identity, capabilities },
          },
        };
      }
      if (request.operation === "book") {
        const { snapshot } = yield* Effect.scoped(
          orderFlow.book({ ...identity, depth: request.depth, live: false }),
        );
        return {
          title: `Order book: ${request.listing.symbol}`,
          metadata: {},
          output: {
            type: "json" as const,
            value: { ...identity, ...snapshot },
          },
        };
      }
      const to = yield* Clock.currentTimeMillis;
      const { snapshot } = yield* Effect.scoped(
        orderFlow.trades({ ...identity, to: to + 1, limit: request.limit }),
      );
      const rows: [number, number, number, string][] = [];
      let buy = 0;
      let sell = 0;
      for (const row of snapshot.data) {
        if (row.price === null || row.amount === null) continue;
        const side = row.side ?? "unknown";
        rows.push([row.time, row.price, row.amount, side]);
        if (side === "buy") buy += row.amount;
        else if (side === "sell") sell += row.amount;
      }
      return {
        title: `Trades: ${request.listing.symbol}`,
        metadata: {},
        output: {
          type: "json" as const,
          value: {
            ...Struct.pick(identity, ["provider", "listing"]),
            coveredFrom: rows[0]?.[0] ?? null,
            to: snapshot.to,
            columns: ["time", "price", "amount", "side"],
            trades: rows,
            totals: {
              count: rows.length,
              buyVolume: round(buy),
              sellVolume: round(sell),
              delta: round(buy - sell),
            },
          },
        },
      };
    }),
  }),
);
