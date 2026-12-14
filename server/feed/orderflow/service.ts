// Purpose: Own the order-flow Feed service and Provider source contracts.
import type { Effect, Scope, Stream } from "effect";
import type {
  BarsRequest,
  BarsSnapshot,
  FeedError,
  OrderBook,
  OrderBookRequest,
  OrderFlowCapabilities,
  TradesFrame,
  TradesRequest,
  TradesSnapshot,
} from "@openchart/feed";
import type { Listing, ProviderListing } from "@openchart/market";

/** A trades session: the snapshot, then for `to: "now"` only trades newer than it. */
export interface TradesSession {
  readonly snapshot: TradesSnapshot;
  readonly updates?: Stream.Stream<TradesFrame, FeedError>;
}

/** An order-book session: one snapshot, then for `live` newer whole books. */
export interface OrderBookSession {
  readonly snapshot: OrderBook;
  readonly updates?: Stream.Stream<OrderBook, FeedError>;
}

/** A Provider's trades for its own listings. */
export interface TradesSource {
  /** Whether this listing has public trades; static metadata, no I/O. */
  readonly supports: (listing: Listing) => boolean;
  /** Read in the caller's Scope; closing it stops the source. */
  readonly observe: (
    request: TradesRequest,
  ) => Effect.Effect<TradesSession, FeedError, Scope.Scope>;
}

/** A Provider's order books for its own listings. */
export interface OrderBookSource {
  /** Whether this listing has a public order book; static metadata, no I/O. */
  readonly supports: (listing: Listing) => boolean;
  /** Read in the caller's Scope; closing it stops the source. */
  readonly observe: (
    request: OrderBookRequest,
  ) => Effect.Effect<OrderBookSession, FeedError, Scope.Scope>;
}

/** Trades and order books routed by provider; sessions share the caller's Scope. */
export interface IOrderFlowFeedService {
  /** Report which order-flow data a listing's provider serves.
   * @example yield* orderFlow.getCapabilities({provider, listing});
   */
  getCapabilities(
    request: ProviderListing,
  ): Effect.Effect<OrderFlowCapabilities, FeedError>;
  /** Observe recent trades and, for `to: "now"`, live trades in the caller's Scope.
   * @example const session = yield* orderFlow.trades({provider, listing, to: "now", limit: 1000});
   */
  trades(
    request: TradesRequest,
  ): Effect.Effect<TradesSession, FeedError, Scope.Scope>;
  /** Observe the top of the book and, for `live`, newer books in the caller's Scope.
   * @example const session = yield* orderFlow.book({provider, listing, depth: 50, live: true});
   */
  book(
    request: OrderBookRequest,
  ): Effect.Effect<OrderBookSession, FeedError, Scope.Scope>;
  /** Observe bars with per-bar order-flow columns in the caller's Scope; bars
   * trades do not fully cover are na. See `observeFlowBars`.
   * @example const session = yield* orderFlow.bars(barsRequest);
   */
  bars(request: BarsRequest): Effect.Effect<
    {
      readonly snapshot: BarsSnapshot;
      readonly updates?: Stream.Stream<BarsSnapshot["data"], FeedError>;
    },
    FeedError,
    Scope.Scope
  >;
}
