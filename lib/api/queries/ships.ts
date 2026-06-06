import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { createApiClient } from "../client";
import type { components } from "../types";

type Ship = components["schemas"]["Ship"];
type Cooldown = components["schemas"]["Cooldown"];
type RepairTransaction = components["schemas"]["RepairTransaction"];
type ScrapTransaction = components["schemas"]["ScrapTransaction"];

/**
 * Fetch a single ship by symbol.
 * Tagged 'my-ships' so all fleet mutations bust it uniformly.
 */
export async function getMyShip(
  token: string,
  shipSymbol: string
): Promise<Ship> {
  "use cache";
  cacheTag("my-ships");
  cacheLife("minutes");

  const client = createApiClient(token);

  const { data, error } = await client.GET("/my/ships/{shipSymbol}", {
    params: { path: { shipSymbol } },
  });

  if (error) {
    throw new Error(`Failed to fetch ship ${shipSymbol}: ${JSON.stringify(error)}`);
  }

  return data.data;
}

/**
 * Fetch the reactor cooldown for a ship.
 * Returns null when there is no active cooldown (API responds 204 No Content).
 * Not cached — this is real-time data polled after actions.
 */
export async function getShipCooldown(
  token: string,
  shipSymbol: string
): Promise<Cooldown | null> {
  const client = createApiClient(token);

  const { data, error, response } = await client.GET(
    "/my/ships/{shipSymbol}/cooldown",
    { params: { path: { shipSymbol } } }
  );

  if (response.status === 204) return null;

  if (error) {
    throw new Error(
      `Failed to fetch cooldown for ${shipSymbol}: ${JSON.stringify(error)}`
    );
  }

  // openapi-fetch unions the 200 and 204 response bodies into {}.
  // We've already handled 204 above, so this is the 200 body.
  const body = data as { data: Cooldown } | undefined;
  return body?.data ?? null;
}

/**
 * Get the estimated repair cost for a ship.
 *
 * Returns a RepairTransaction with the total price. Not cached — cost changes
 * as components degrade or are installed/removed.
 *
 * Ship must be DOCKED at a SHIPYARD waypoint.
 */
export async function getRepairCost(
  token: string,
  shipSymbol: string
): Promise<RepairTransaction> {
  const client = createApiClient(token);

  const { data, error } = await client.GET("/my/ships/{shipSymbol}/repair", {
    params: { path: { shipSymbol } },
  });

  if (error) {
    throw new Error(
      `Failed to fetch repair cost for ${shipSymbol}: ${JSON.stringify(error)}`
    );
  }

  return data.data.transaction;
}

/**
 * Get the estimated scrap value for a ship.
 *
 * Returns a ScrapTransaction with the total price. Not cached — value changes
 * as components are installed/removed.
 *
 * Ship must be DOCKED at a SHIPYARD waypoint.
 */
export async function getScrapValue(
  token: string,
  shipSymbol: string
): Promise<ScrapTransaction> {
  const client = createApiClient(token);

  const { data, error } = await client.GET("/my/ships/{shipSymbol}/scrap", {
    params: { path: { shipSymbol } },
  });

  if (error) {
    throw new Error(
      `Failed to fetch scrap value for ${shipSymbol}: ${JSON.stringify(error)}`
    );
  }

  return data.data.transaction;
}
