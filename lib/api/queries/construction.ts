import "server-only";

import { createApiClient } from "../client";
import type { components } from "../types";

type Construction = components["schemas"]["Construction"];

/**
 * Fetch the current construction status for a waypoint.
 *
 * Returns the list of required materials, how many units of each have been
 * fulfilled so far, and whether construction is complete.
 *
 * Requires a waypoint with `isUnderConstruction === true`. The caller is
 * responsible for checking construction status before supply runs.
 */
export async function getConstructionSite(
  token: string,
  systemSymbol: string,
  waypointSymbol: string
): Promise<Construction> {
  const client = createApiClient(token);

  const { data, error } = await client.GET(
    "/systems/{systemSymbol}/waypoints/{waypointSymbol}/construction",
    {
      params: { path: { systemSymbol, waypointSymbol } },
    }
  );

  if (error) {
    throw new Error(
      `Failed to fetch construction site at ${waypointSymbol}: ${JSON.stringify(error)}`
    );
  }

  return data.data;
}

/**
 * Supply a construction site with cargo from a ship.
 *
 * The ship must have the specified good in its cargo hold. Units are removed
 * from the ship's cargo and added to the construction site's material progress.
 *
 * Returns the updated construction status and ship cargo after the supply.
 */
export async function supplyConstructionSite(params: {
  token: string;
  systemSymbol: string;
  waypointSymbol: string;
  shipSymbol: string;
  tradeSymbol: string;
  units: number;
}): Promise<{
  construction: Construction;
  cargo: components["schemas"]["ShipCargo"];
}> {
  const { token, systemSymbol, waypointSymbol, shipSymbol, tradeSymbol, units } = params;
  const client = createApiClient(token);

  const { data, error } = await client.POST(
    "/systems/{systemSymbol}/waypoints/{waypointSymbol}/construction/supply",
    {
      params: { path: { systemSymbol, waypointSymbol } },
      body: { shipSymbol, tradeSymbol: tradeSymbol as components["schemas"]["TradeSymbol"], units },
    }
  );

  if (error) {
    throw new Error(
      `Failed to supply construction site at ${waypointSymbol}: ${JSON.stringify(error)}`
    );
  }

  return data.data;
}
