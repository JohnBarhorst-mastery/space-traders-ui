"use server";

import { findRoute } from "@/lib/routing";
import { getMyShips } from "@/lib/api/queries/fleet";
import type { ShipOption } from "@/components/markets/SendShipPanel";

/**
 * Compute routing options for all ships heading to a given waypoint.
 *
 * Called lazily from WaypointSendShip when the user expands the send-ship
 * dropdown on a waypoint row. Ships already stationed at the destination are
 * excluded — there's nothing to send.
 *
 * getMyShips is 'use cache'-tagged so it is free on a warm cache; findRoute
 * calls are parallelised and hit SQLite for waypoint data after the first load.
 */
export async function getShipRoutingOptions(
  waypointSymbol: string
): Promise<ShipOption[]> {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) return [];

  const { data: ships } = await getMyShips(token, {});

  // Exclude ships already docked or orbiting at this exact waypoint — they're
  // already there. IN_TRANSIT ships are included so the user can see them.
  const candidates = ships.filter(
    (s) =>
      !(
        s.nav.waypointSymbol === waypointSymbol &&
        s.nav.status !== "IN_TRANSIT"
      )
  );

  const options = await Promise.all(
    candidates.map(async (ship): Promise<ShipOption> => {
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

  return options;
}
