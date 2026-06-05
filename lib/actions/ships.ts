"use server";

import { updateTag } from "next/cache";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";

type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];

function getToken(): string {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) throw new Error("SPACETRADERS_TOKEN is not set.");
  return token;
}

/**
 * Move a ship from DOCKED to IN_ORBIT.
 * Idempotent — safe to call when already in orbit.
 */
export async function orbitShip(
  shipSymbol: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
    params: { path: { shipSymbol } },
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {};
}

/**
 * Move a ship from IN_ORBIT to DOCKED.
 * Idempotent — safe to call when already docked.
 */
export async function dockShip(
  shipSymbol: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
    params: { path: { shipSymbol } },
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {};
}

/**
 * Navigate a ship to a waypoint within the same system.
 * Ship must be IN_ORBIT. Returns IN_TRANSIT with nav.route.arrival set.
 */
export async function navigateShip(
  shipSymbol: string,
  waypointSymbol: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
    params: { path: { shipSymbol } },
    body: { waypointSymbol },
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {};
}

/**
 * Update a ship's flight mode (DRIFT / STEALTH / CRUISE / BURN).
 * Can be changed regardless of nav status (except IN_TRANSIT where it has no effect).
 */
export async function patchShipNav(
  shipSymbol: string,
  flightMode: ShipNavFlightMode
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.PATCH("/my/ships/{shipSymbol}/nav", {
    params: { path: { shipSymbol } },
    body: { flightMode },
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {};
}

/**
 * Refuel a ship to full capacity from the market at its current docked waypoint.
 * Credits are deducted; busts both ships and agent caches.
 */
export async function refuelShip(
  shipSymbol: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
    params: { path: { shipSymbol } },
    body: {},
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  updateTag("my-agent"); // credits change
  return {};
}
