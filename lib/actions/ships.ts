"use server";

import { updateTag } from "next/cache";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";

type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];
type Cooldown = components["schemas"]["Cooldown"];
type Survey = components["schemas"]["Survey"];

// ─── Shared result types (returned by extraction/survey actions) ─────────────

export type ExtractActionResult = {
  type: "extract";
  symbol: string;
  units: number;
};
export type SiphonActionResult = {
  type: "siphon";
  symbol: string;
  units: number;
};
export type SurveyActionResult = {
  type: "survey";
  surveys: Survey[];
};
export type ActionResult =
  | ExtractActionResult
  | SiphonActionResult
  | SurveyActionResult;

type ExtractionResponse = {
  result?: ActionResult;
  cooldown?: Cooldown;
  error?: string;
};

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

/**
 * Extract resources from an asteroid / debris field / engineered asteroid.
 * Requires: IN_ORBIT, extractable waypoint type, MOUNT_MINING_LASER_*.
 * Places the ship on cooldown.
 */
export async function extractResources(
  shipSymbol: string
): Promise<ExtractionResponse> {
  const client = createApiClient(getToken());

  const { data, error } = await client.POST(
    "/my/ships/{shipSymbol}/extract",
    { params: { path: { shipSymbol } } }
  );

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {
    result: {
      type: "extract",
      symbol: data.data.extraction.yield.symbol,
      units: data.data.extraction.yield.units,
    },
    cooldown: data.data.cooldown,
  };
}

/**
 * Siphon gases from a gas giant.
 * Requires: IN_ORBIT, GAS_GIANT waypoint, MOUNT_GAS_SIPHON_* + MODULE_GAS_PROCESSOR_I.
 * Places the ship on cooldown.
 */
export async function siphonResources(
  shipSymbol: string
): Promise<ExtractionResponse> {
  const client = createApiClient(getToken());

  const { data, error } = await client.POST(
    "/my/ships/{shipSymbol}/siphon",
    { params: { path: { shipSymbol } } }
  );

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {
    result: {
      type: "siphon",
      symbol: data.data.siphon.yield.symbol,
      units: data.data.siphon.yield.units,
    },
    cooldown: data.data.cooldown,
  };
}

/**
 * Survey the current waypoint to generate targeted extraction deposits.
 * Requires: IN_ORBIT, extractable waypoint type, MOUNT_SURVEYOR_*.
 * Places the ship on cooldown.
 */
export async function createSurvey(
  shipSymbol: string
): Promise<ExtractionResponse> {
  const client = createApiClient(getToken());

  const { data, error } = await client.POST(
    "/my/ships/{shipSymbol}/survey",
    { params: { path: { shipSymbol } } }
  );

  if (error) return { error: formatApiError(error) };

  // Survey does not change ship state directly (no cargo mutation), so we only
  // need to bust ships to refresh the cooldown counter.
  updateTag("my-ships");
  return {
    result: {
      type: "survey",
      surveys: data.data.surveys,
    },
    cooldown: data.data.cooldown,
  };
}
