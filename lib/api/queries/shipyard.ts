import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { createApiClient } from "../client";
import { saveShipyardSnapshot } from "@/lib/db/shipyard";
import type { components } from "../types";

type Shipyard = components["schemas"]["Shipyard"];

/**
 * Fetch shipyard data for a waypoint.
 *
 * The API returns two different shapes depending on whether a ship belonging
 * to the agent is present at the waypoint:
 *
 *   Sparse (no ship present):
 *     - shipTypes[]   — available ship types (symbols only, no prices)
 *     - modificationsFee is NOT included
 *
 *   Rich (own ship present):
 *     - ships[]       — full ShipyardShip objects with purchasePrice, specs
 *     - transactions[] — recent purchase history
 *     - modificationsFee — flat fee per mount/module slot modification
 *
 * Cached for a few minutes. Bust via updateTag(`shipyard-${waypointSymbol}`)
 * after purchases.
 */
export async function getShipyard(
  token: string,
  systemSymbol: string,
  waypointSymbol: string
): Promise<Shipyard> {
  "use cache";
  cacheTag(`shipyard-${waypointSymbol}`);
  cacheLife("minutes");

  const client = createApiClient(token);

  const { data, error } = await client.GET(
    "/systems/{systemSymbol}/waypoints/{waypointSymbol}/shipyard",
    {
      params: { path: { systemSymbol, waypointSymbol } },
    }
  );

  if (error) {
    throw new Error(
      `Failed to fetch shipyard at ${waypointSymbol}: ${JSON.stringify(error)}`
    );
  }

  try {
    saveShipyardSnapshot(data.data);
  } catch {
    // Non-fatal — live data is still returned
  }

  return data.data;
}
