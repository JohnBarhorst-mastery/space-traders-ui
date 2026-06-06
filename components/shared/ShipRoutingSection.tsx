import "server-only";

import { findRoute } from "@/lib/routing";
import SendShipPanel, { type ShipOption } from "@/components/shared/SendShipPanel";
import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];

/**
 * Async server component that computes routes for all non-docked ships and
 * renders SendShipPanel. Wrapped in <Suspense> by MarketView so the trade
 * table renders immediately while routing streams in.
 */
export default async function ShipRoutingSection({
  ships,
  waypointSymbol,
}: {
  ships: Ship[];
  waypointSymbol: string;
}) {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token || ships.length === 0) return null;

  // Compute routes for all ships in parallel
  const shipOptions: ShipOption[] = await Promise.all(
    ships.map(async (ship): Promise<ShipOption> => {
      let route;
      try {
        route = await findRoute(token, ship, waypointSymbol);
      } catch {
        route = { legs: [], viable: false, totalSecs: 0, totalFuelCost: 0 };
      }

      const arrival = ship.nav.route?.arrival
        ? new Date(ship.nav.route.arrival).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })
        : undefined;

      return {
        symbol: ship.symbol,
        shortName: ship.symbol.split("-").slice(1).join("-"),
        currentWaypoint: ship.nav.waypointSymbol,
        status: ship.nav.status,
        arrivalAt: arrival,
        route,
      };
    })
  );

  return (
    <SendShipPanel ships={shipOptions} destinationWaypoint={waypointSymbol} />
  );
}
