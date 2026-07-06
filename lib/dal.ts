import "server-only";

import { cache } from "react";
import {
  getMyAgent as queryGetMyAgent,
  getMyAgentEvents as queryGetMyAgentEvents,
  getMyAccount as queryGetMyAccount,
} from "./api/queries/agent";
import { getMyContracts as queryGetMyContracts } from "./api/queries/contracts";
import { getMyShips as queryGetMyShips, getAllMyShips as queryGetAllMyShips } from "./api/queries/fleet";
import {
  getMyShip as queryGetMyShip,
} from "./api/queries/ships";
import {
  getSystemWaypoints as queryGetSystemWaypoints,
  getSystem as queryGetSystem,
  type GetSystemWaypointsOpts,
} from "./api/queries/systems";
import { getMarket as queryGetMarket } from "./api/queries/market";
import { getJumpGate as queryGetJumpGate } from "./api/queries/jump-gate";
import { getShipyard as queryGetShipyard } from "./api/queries/shipyard";
import {
  getRepairCost as queryGetRepairCost,
  getScrapValue as queryGetScrapValue,
} from "./api/queries/ships";
import {
  getSurveysForWaypoint as dbGetSurveysForWaypoint,
} from "./db/surveys";
import type { StoredSurvey } from "./mining-utils";

export type { StoredSurvey };

/**
 * Reads the Space Traders agent token from the environment.
 * Wrapped in React.cache so the env read and validation run once per request.
 *
 * In a future auth implementation, this will read from an httpOnly cookie instead.
 */
const getToken = cache((): string => {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) {
    throw new Error(
      "SPACETRADERS_TOKEN is not set. Add it to .env.local to continue."
    );
  }
  return token;
});

/**
 * Get the authenticated agent's details.
 * React.cache deduplicates concurrent calls within a single render pass.
 */
export const getMyAgent = cache(async () => {
  return queryGetMyAgent(getToken());
});

/**
 * Get recent events for the authenticated agent.
 */
export const getMyAgentEvents = cache(async () => {
  return queryGetMyAgentEvents(getToken());
});

/**
 * Get the authenticated agent's account details.
 */
export const getMyAccount = cache(async () => {
  return queryGetMyAccount(getToken());
});

/**
 * Get a page of the authenticated agent's contracts.
 * Defaults to page 1, limit 20.
 */
export const getMyContracts = cache(
  async (opts: { page?: number; limit?: number } = {}) => {
    return queryGetMyContracts(getToken(), opts);
  }
);

/**
 * Get a page of the authenticated agent's ships.
 * Defaults to page 1, limit 20.
 */
export const getMyShips = cache(
  async (opts: { page?: number; limit?: number } = {}) => {
    return queryGetMyShips(getToken(), opts);
  }
);

/**
 * Fetch all ships across every page and return a single flat array.
 *
 * Prefer this over getMyShips for any use case that needs the complete fleet
 * (routing, probes, docked ship detection, system overlays, etc.). The result
 * is Next.js-cached for minutes and tagged "my-ships" so it is invalidated
 * together with getMyShips whenever a ship mutation fires updateTag("my-ships").
 *
 * React.cache deduplicates concurrent RSC calls within a single render pass.
 */
export const getAllMyShips = cache(async () => {
  return queryGetAllMyShips(getToken());
});

/**
 * Get a single ship by symbol.
 * React.cache deduplicates repeated calls within the same render (e.g. from
 * both the detail page and NavControls).
 */
export const getMyShip = cache(async (shipSymbol: string) => {
  return queryGetMyShip(getToken(), shipSymbol);
});

/**
 * Get waypoints for a star system, with optional type/trait filtering.
 * React.cache key includes all arguments.
 */
export const getSystemWaypoints = cache(
  async (systemSymbol: string, opts: GetSystemWaypointsOpts = {}) => {
    return queryGetSystemWaypoints(getToken(), systemSymbol, opts);
  }
);

/**
 * Get market data for a waypoint.
 * Derives systemSymbol from the first two dash-separated parts of waypointSymbol.
 * React.cache deduplicates concurrent calls within a single render pass.
 */
export const getMarket = cache(async (waypointSymbol: string) => {
  const systemSymbol = waypointSymbol.split("-").slice(0, 2).join("-");
  return queryGetMarket(getToken(), systemSymbol, waypointSymbol);
});

/**
 * Get a single star system by symbol.
 * Used by the routing engine for galactic coordinate lookups (warp distance).
 * SQLite-backed with 1-day TTL; React.cache deduplicates within a render.
 */
export const getSystem = cache(async (systemSymbol: string) => {
  return queryGetSystem(getToken(), systemSymbol);
});

/**
 * Get jump gate connections for a waypoint.
 * SQLite-backed with 1-day TTL; React.cache deduplicates within a render.
 * Derives systemSymbol from the first two dash-separated parts of waypointSymbol.
 */
export const getJumpGate = cache(async (waypointSymbol: string) => {
  const systemSymbol = waypointSymbol.split("-").slice(0, 2).join("-");
  return queryGetJumpGate(getToken(), systemSymbol, waypointSymbol);
});

/**
 * Get all non-expired surveys for a waypoint from the local SQLite cache.
 *
 * Synchronous SQLite read wrapped in React.cache so multiple calls within
 * the same render pass (e.g. ShipDetail + NavControls) share one read.
 *
 * Does NOT hit the SpaceTraders API — surveys are only created via
 * `createSurvey` and persisted automatically by that server action.
 */
export const getSurveysForWaypoint = cache(
  (waypointSymbol: string): StoredSurvey[] => {
    return dbGetSurveysForWaypoint(waypointSymbol);
  }
);

/**
 * Get shipyard data for a waypoint.
 * Derives systemSymbol from the first two dash-separated parts of waypointSymbol.
 * Cached for minutes; bust via updateTag(`shipyard-${waypointSymbol}`) after purchases.
 */
export const getShipyard = cache(async (waypointSymbol: string) => {
  const systemSymbol = waypointSymbol.split("-").slice(0, 2).join("-");
  return queryGetShipyard(getToken(), systemSymbol, waypointSymbol);
});

/**
 * Get the estimated repair cost for a ship.
 * Live API call — not cached across requests. React.cache deduplicates within
 * a single render pass (e.g. ShipyardView + ShipMaintenancePanel).
 */
export const getRepairCost = cache(async (shipSymbol: string) => {
  return queryGetRepairCost(getToken(), shipSymbol);
});

/**
 * Get the estimated scrap value for a ship.
 * Live API call — not cached across requests.
 */
export const getScrapValue = cache(async (shipSymbol: string) => {
  return queryGetScrapValue(getToken(), shipSymbol);
});
