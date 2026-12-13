// Purpose: Map CCXT's typed error hierarchy into Dataset reasons.

import {
  ArgumentsRequired,
  AuthenticationError,
  BadRequest,
  BadResponse,
  BadSymbol,
  DDoSProtection,
  NotSupported,
  RateLimitExceeded,
  RestrictedLocation,
} from "ccxt";
import {
  DatasetFailure,
  DatasetReasons,
  type DatasetReason,
} from "@openchart/server/data/dataset";

/** The Dataset reason for a CCXT error. Subclasses are tested before their
 * parents (BadSymbol before BadRequest); authentication covers PermissionDenied
 * and suspended accounts, BadResponse covers NullResponse. Network,
 * maintenance and unknown failures mean unavailable.
 * @example ccxtReason(new ccxt.BadSymbol("binance does not have market symbol X")); // Dataset.NotFound
 */
export function ccxtReason(cause: unknown): DatasetReason {
  if (cause instanceof RateLimitExceeded || cause instanceof DDoSProtection)
    return new DatasetReasons.RateLimited();
  // RestrictedLocation: the exchange refuses this region.
  if (
    cause instanceof AuthenticationError ||
    cause instanceof RestrictedLocation
  )
    return new DatasetReasons.AccessDenied();
  if (cause instanceof BadSymbol) return new DatasetReasons.NotFound();
  if (cause instanceof NotSupported) return new DatasetReasons.Unsupported();
  if (cause instanceof BadRequest || cause instanceof ArgumentsRequired)
    return new DatasetReasons.InvalidQuery({
      detail: "The exchange rejected the request.",
    });
  if (cause instanceof BadResponse) return new DatasetReasons.InvalidResult();
  return new DatasetReasons.Unavailable();
}

/** Preserve deliberate failures and map everything else with {@link ccxtReason};
 * the original error stays as the server-only cause.
 * @example const failure = ccxtError(new ccxt.NetworkError("timeout"));
 */
export function ccxtError(cause: unknown): DatasetFailure {
  if (cause instanceof DatasetFailure) return cause;
  return new DatasetFailure(ccxtReason(cause), { cause });
}
