// Purpose: Adapt CCXT markets to listings whose venue is the exchange id.
import { Effect } from "effect";
import type { RowOf } from "@openchart/server/data/dataset";
import type { Listing, MarketType, ProviderId } from "@openchart/market";
import type { Dataset } from "@openchart/server/data/dataset";
import { datasetFailure } from "@openchart/server/feed/errors";
import type { SymbologySource } from "@openchart/server/feed/symbology/service";
import { ccxtMarkets } from "@openchart/server/data/providers/ccxt/datasets/definitions/markets";

type Row = RowOf<typeof ccxtMarkets>;

/** Readable market name: the pair, then the contract kind for derivatives. */
function marketName(row: Row): string {
  const pair = `${row.base} / ${row.quote}`;
  if (row.type === "swap") return `${pair} Perpetual`;
  if (row.type === "future")
    return row.expiry === undefined
      ? `${pair} Future`
      : `${pair} Future ${new Date(row.expiry).toISOString().slice(0, 10)}`;
  return pair;
}

const marketTypes = {
  spot: "spot",
  swap: "perpetual",
  future: "future",
} as const satisfies Record<Row["type"], MarketType>;

/** One market as a listing. `venue` is the CCXT exchange id, which with the
 * unified symbol is the listing identity; display names never are.
 * @example marketListing({exchange: 'kraken', symbol: 'BTC/USD', ...}).venue; // "kraken"
 */
export function marketListing(row: Row): Listing {
  return {
    symbol: row.symbol,
    name: marketName(row),
    class: row.type === "future" ? "future" : "crypto",
    marketType: marketTypes[row.type],
    venue: row.exchange,
    currency: row.quote,
  };
}

/** Map native markets to consumer listings without merging exchanges.
 * Search asks for the caller's limit so wide queries stay bounded. Live
 * searches persist their hits; whole-catalog indexing is not offered yet.
 * @example const symbols = ccxtSymbologyFeed(dataset, providerId);
 */
export function ccxtSymbologyFeed(
  dataset: Dataset<typeof ccxtMarkets>,
  providerId: ProviderId,
): SymbologySource {
  const adapt = (rows: readonly Row[]) =>
    rows.map((row) => ({ provider: providerId, listing: marketListing(row) }));
  return {
    providerId,
    search: (request) =>
      dataset
        .search({ query: request.query, limit: request.limit })
        .pipe(Effect.mapError(datasetFailure(providerId)), Effect.map(adapt)),
  };
}
