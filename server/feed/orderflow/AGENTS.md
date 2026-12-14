# Order-flow Feed

Owns trades and order-book services, provider routing and Hose handling.

- service.ts: sessions return a snapshot and optional updates in the caller's
  Scope; closing it stops the source. Providers implement `TradesSource` and
  `OrderBookSource` against their own Dataset declarations.
- provisioner.ts routes by exact Definition identity through `ProviderFeeds`
  `trades`/`orderBook`, never field matching or fallback. It acquires no
  resources; live requests require updates.
- Trade updates carry only trades newer than the snapshot. Book updates are
  whole books; a reader may skip any of them.
- Coverage is honest: a trades snapshot is complete from its first trade to
  `to`; sources never pad or invent trades or levels.
- bars.ts totals trades per bar over the bars service's observe (injected by
  layer.ts): na unless trades cover the whole bar; rows only move forward.
- hose-handler.ts owns parsing and framing; server/index.ts registers it.
