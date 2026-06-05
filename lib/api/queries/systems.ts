import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { createApiClient } from "../client";
import type { components, operations } from "../types";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointType = components["schemas"]["WaypointType"];
type WaypointTraitSymbol = components["schemas"]["WaypointTraitSymbol"];
type Meta = components["schemas"]["Meta"];

export interface WaypointsPage {
  data: Waypoint[];
  meta: Meta;
}

export type GetSystemWaypointsOpts = {
  page?: number;
  limit?: number;
  type?: WaypointType;
  traits?: WaypointTraitSymbol | WaypointTraitSymbol[];
};

/**
 * Fetch waypoints for a star system, with optional type/trait filtering.
 * Cached per system — systems change infrequently.
 */
export async function getSystemWaypoints(
  token: string,
  systemSymbol: string,
  opts: GetSystemWaypointsOpts = {}
): Promise<WaypointsPage> {
  "use cache";
  cacheTag(`system-${systemSymbol}`);
  cacheLife("hours");

  const { page = 1, limit = 20, type, traits } = opts;
  const client = createApiClient(token);

  const { data, error } = await client.GET(
    "/systems/{systemSymbol}/waypoints",
    {
      params: {
        path: { systemSymbol },
        query: {
          page,
          limit,
          ...(type ? { type } : {}),
          ...(traits ? { traits: Array.isArray(traits) ? traits : [traits] } : {}),
        } as operations["get-system-waypoints"]["parameters"]["query"],
      },
    }
  );

  if (error) {
    throw new Error(
      `Failed to fetch waypoints for ${systemSymbol}: ${JSON.stringify(error)}`
    );
  }

  return { data: data.data, meta: data.meta };
}
