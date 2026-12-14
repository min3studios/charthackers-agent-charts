// Purpose: Trades, order books and order-flow capabilities share the scoped Hose boundary.

import { Effect, Schema, Stream } from "effect";
import {
  OrderBookMessage,
  OrderFlowChannelRequest,
  TradesMessage,
} from "@openchart/feed";
import { streamChannel } from "@openchart/server/lib/hose";
import { Feed } from "@openchart/server/feed/service";

const encodeTrades = Schema.encodeSync(TradesMessage);
const encodeBook = Schema.encodeSync(OrderBookMessage);

/**
 * Handles order-flow opens using the connection's application context.
 *
 * orderflow.capabilities --> capabilities ---------------------------> done
 * orderflow.trades --------> snapshot --> trades --> trades --> ... --> done
 * orderflow.book ----------> book --> book --> book --> ...        --> done
 *
 * Finite requests (`to` a timestamp, `live: false`) end after the snapshot.
 * Hose carries each payload in a `data` message and reports failures with
 * `error`; caller cancellation closes the channel and stops source work.
 * @example hoseRouter.route('orderflow.trades', orderFlowChannel);
 */
export const orderFlowChannel = streamChannel(
  { parse: Schema.decodeUnknownSync(OrderFlowChannelRequest) },
  (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { orderFlow } = yield* (yield* Feed).get();
        if (input.type === "orderflow.capabilities")
          return Stream.succeed<unknown>(
            yield* orderFlow.getCapabilities(input.request),
          );
        if (input.type === "orderflow.trades") {
          const session = yield* orderFlow.trades(input.request);
          const snapshot = Stream.succeed<unknown>(
            encodeTrades({ type: "snapshot", snapshot: session.snapshot }),
          );
          if (!session.updates) return snapshot;
          return Stream.concat(
            snapshot,
            session.updates.pipe(
              Stream.map((data) => encodeTrades({ type: "trades", data })),
            ),
          );
        }
        const session = yield* orderFlow.book(input.request);
        const snapshot = Stream.succeed<unknown>(
          encodeBook({ type: "book", book: session.snapshot }),
        );
        if (!session.updates) return snapshot;
        return Stream.concat(
          snapshot,
          session.updates.pipe(
            Stream.map((book) => encodeBook({ type: "book", book })),
          ),
        );
      }),
    ),
);
