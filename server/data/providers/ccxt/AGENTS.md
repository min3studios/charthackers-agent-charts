# ccxt Provider

Public market data from many crypto exchanges through CCXT. Native
declarations and I/O live in `datasets/`, consumer adaptation and static
bindings in `feed/`, exchange instances in `client.ts`.

- Identity is the CCXT exchange id (`Listing.venue`) plus the unified symbol;
  never merge exchanges or map to another Provider's listings.
- `config.ts` owns the default exchanges. Removing an id retires saved charts.
- `client.ts` owns instances: created on first use, closed with the
  activation. Load markets on demand, never at activation. `client.ts` saves raw
  markets and refreshes stale ones on a separate instance; `datasets/markets.ts`
  saves search rows. Use CCXT's rate limiter; call CCXT REST only through `use`.
  Only `client.ts` calls watches and market loading directly.
- Map CCXT errors only in `errors.ts`, subclasses before parents.
- History pages at the documented page size and continues after the last
  candle; never fill gaps or partial candles.
- Streams share one watch per pair (`client.ts` reconnects; candles and
  trades backfill, books resync). Updates only move forward.
- Trades history walks back in windows under a page budget; many exchanges
  keep only recent trades. Books have no history; streams sample them.
  Order execution does not belong in a data Provider.
