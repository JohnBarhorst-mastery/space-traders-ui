"use server";

import { findRoute } from "@/lib/routing";
import { getMyShips } from "@/lib/api/queries/fleet";
import { sendShipToWaypoint } from "@/lib/actions/ships";
import type { ShipOption } from "@/components/shared/SendShipPanel";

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

/**
 * Compute and dispatch the first route leg for a ship to a destination.
 *
 * Used by hub cards where full per-ship route rendering is unnecessary.
 */
export async function sendShipToDiscoveredWaypoint(
  shipSymbol: string,
  waypointSymbol: string
): Promise<{ error?: string; legLabel?: string }> {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) return { error: "SPACETRADERS_TOKEN is not set" };

  const { data: ships } = await getMyShips(token, {});
  const ship = ships.find((s) => s.symbol === shipSymbol);
  if (!ship) return { error: `Ship ${shipSymbol} not found` };

  const route = await findRoute(token, ship, waypointSymbol);
  if (!route.viable || route.legs.length === 0) {
    return { error: "No viable route found" };
  }

  const firstLeg = route.legs[0];
  const dispatched = await sendShipToWaypoint(
    shipSymbol,
    firstLeg.waypointSymbol,
    firstLeg.legType
  );

  if (dispatched.error) return dispatched;

  const shortWp = firstLeg.waypointSymbol.split("-").slice(1).join("-");
  const legLabel = `${firstLeg.legType.toUpperCase()} -> ${shortWp}`;
  return { legLabel };
}
