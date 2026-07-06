"use server";

import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { saveSurveys } from "@/lib/db/surveys";
import { upsertCachedWaypoint } from "@/lib/db/waypoints";
import type { components } from "@/lib/api/types";
import type { LegType } from "@/lib/routing";
import { safeRevalidateTag } from "@/lib/cache/safe-revalidate-tag";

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

function updateTag(tag: string): void {
  safeRevalidateTag(tag);
}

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
 * Refuel a ship to full capacity.
 *
 * - Default (fromCargo omitted / false): buys fuel from the market at the
 *   ship's current docked waypoint. Requires DOCKED + MARKETPLACE trait.
 *   Deducts credits.
 * - fromCargo: true — consumes FUEL trade goods from the ship's cargo hold.
 *   No MARKETPLACE required; works anywhere the ship is docked.
 *
 * Both modes bust ships + agent caches.
 */
export async function refuelShip(
  shipSymbol: string,
  fromCargo = false
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
    params: { path: { shipSymbol } },
    body: fromCargo ? { fromCargo: true } : {},
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  updateTag("my-agent"); // credits may change (market refuel)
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
 *
 * Surveys are persisted to SQLite so they survive page refreshes and can
 * be shared with other ships in the fleet.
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

  // Persist all returned surveys to SQLite before returning.
  saveSurveys(data.data.surveys);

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

/**
 * Extract resources using a targeted survey.
 * Requires: IN_ORBIT, extractable waypoint type, MOUNT_MINING_LASER_*.
 * Places the ship on cooldown.
 *
 * The survey must match the current waypoint's symbol — the API enforces this.
 * On survey exhaustion (API error containing "exhaust" or "expir"), the caller
 * is responsible for removing the survey from SQLite via `removeSurvey`.
 */
export async function extractResourcesWithSurvey(
  shipSymbol: string,
  survey: Survey
): Promise<ExtractionResponse> {
  const client = createApiClient(getToken());

  const { data, error } = await client.POST(
    "/my/ships/{shipSymbol}/extract/survey",
    {
      params: { path: { shipSymbol } },
      body: survey,
    }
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
 * Warp a ship to a waypoint in another star system.
 * Requires: IN_ORBIT, MODULE_WARP_DRIVE_* installed, sufficient fuel.
 * Returns IN_TRANSIT with nav.route.arrival set.
 */
export async function warpShip(
  shipSymbol: string,
  waypointSymbol: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST("/my/ships/{shipSymbol}/warp", {
    params: { path: { shipSymbol } },
    body: { waypointSymbol },
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {};
}

/**
 * Jump a ship to a connected waypoint via a jump gate.
 * Requires: IN_ORBIT, JUMP_GATE waypoint type, gate must be connected to destination.
 * Jump is instantaneous but places the ship on cooldown.
 * Consumes 1 unit of ANTIMATTER from the local market.
 */
export async function jumpShip(
  shipSymbol: string,
  waypointSymbol: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST("/my/ships/{shipSymbol}/jump", {
    params: { path: { shipSymbol } },
    body: { waypointSymbol },
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {};
}

/**
 * Chart the waypoint at the ship's current location.
 *
 * Most waypoints in new systems are UNCHARTED — their traits are hidden.
 * Charting permanently reveals traits for all agents and earns credits.
 *
 * Requires: ship at the waypoint (any status).
 * No cooldown. The chart response includes the waypoint with real traits revealed.
 *
 * Side effect: updates the SQLite waypoint cache with the revealed traits so
 * subsequent reads (getCachedSystemWaypoints, getCachedWaypointsByTrait) see
 * the correct MARKETPLACE / SHIPYARD / etc. traits immediately.
 */
export async function chartWaypoint(
  shipSymbol: string
): Promise<{
  waypointSymbol?: string;
  /** True if the chart reveals a MARKETPLACE trait. */
  hasMarket?: boolean;
  /** True if the chart reveals a SHIPYARD trait. */
  hasShipyard?: boolean;
  /** Credits earned from charting this waypoint. */
  creditsEarned?: number;
  error?: string;
}> {
  const client = createApiClient(getToken());

  const { data, error } = await client.POST(
    "/my/ships/{shipSymbol}/chart",
    { params: { path: { shipSymbol } } }
  );

  if (error) return { error: formatApiError(error) };

  const waypoint = data.data.waypoint;

  // Persist revealed traits to SQLite so the rest of the automation sees them
  upsertCachedWaypoint(waypoint);

  updateTag("my-ships");
  updateTag("my-agent"); // credits change from chart reward

  return {
    waypointSymbol: waypoint.symbol,
    hasMarket: waypoint.traits.some((t) => t.symbol === "MARKETPLACE"),
    hasShipyard: waypoint.traits.some((t) => t.symbol === "SHIPYARD"),
    creditsEarned: data.data.transaction.totalPrice,
  };
}

/**
 * Jettison cargo from a ship's hold.
 * Any nav status is valid — the API does not restrict by location.
 * Busts my-ships to refresh cargo count.
 */
export async function jettisonCargo(
  shipSymbol: string,
  symbol: string,
  units: number
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST("/my/ships/{shipSymbol}/jettison", {
    params: { path: { shipSymbol } },
    body: { symbol: symbol as components["schemas"]["TradeSymbol"], units },
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {};
}

/**
 * Dispatch a ship toward a destination waypoint using the specified leg type.
 *
 * This sends the FIRST leg of a multi-hop route. For multi-stop routes
 * (e.g. navigate to fuel source, then navigate to destination), the caller
 * must dispatch subsequent legs manually after each arrival.
 *
 * - "navigate": intra-system, uses POST /navigate
 * - "warp": cross-system, uses POST /warp (requires warp drive)
 * - "jump": cross-system, uses POST /jump (requires jump gate)
 */
export async function sendShipToWaypoint(
  shipSymbol: string,
  waypointSymbol: string,
  legType: LegType
): Promise<{ error?: string }> {
  switch (legType) {
    case "navigate":
      return navigateShip(shipSymbol, waypointSymbol);
    case "warp":
      return warpShip(shipSymbol, waypointSymbol);
    case "jump":
      return jumpShip(shipSymbol, waypointSymbol);
  }
}
