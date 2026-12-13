# CCXT declarations

- These files describe CCXT-native data and never perform I/O, import `ccxt`,
  or import Feed implementations.
- Every key names its exchange: rows are never merged across exchanges.
- `symbol` is the CCXT unified symbol; `time` uses UTC Unix milliseconds.
  Count limits actual rows, not elapsed buckets.
- `asOf` is the local observation time that orders REST and stream reads.
