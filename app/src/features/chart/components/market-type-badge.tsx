// Purpose: Tag a listing as spot, perpetual or dated future so one pair's markets are told apart.
import type { Listing, MarketType } from "@openchart/market";
import { Badge } from "@openchart/app/components/ui/badge";

const labels: Record<MarketType, string> = {
  spot: "Spot",
  perpetual: "Perp",
  future: "Futures",
};

/** The listing's market type as a compact tag; nothing for listings without one.
 * @example <MarketTypeBadge listing={{ symbol: "SOL/USDT:USDT", currency: "USDT", marketType: "perpetual" }} />
 */
export function MarketTypeBadge({ listing }: { listing: Listing }) {
  if (!listing.marketType) return null;
  return (
    <Badge
      variant={listing.marketType === "spot" ? "outline" : "secondary"}
      className="px-1.5 py-0 font-medium"
    >
      {labels[listing.marketType]}
    </Badge>
  );
}
