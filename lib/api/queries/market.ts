import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { createApiClient } from "../client";
import { saveMarketSnapshot } from "@/lib/db/market";
import type { components } from "../types";

type Market = components["schemas"]["Market"];

/**
 * Fetch market data for a waypoint.
 *
 * The API returns exports/imports/exchange always; tradeGoods and transactions
 * are only present when a ship belonging to the agent is at the waypoint.
 *
 * Cached for a few minutes — prices drift gradually, so staleness of <5 min
 * is acceptable. Bust via updateTag(`market-${waypointSymbol}`) after trades.
 *
 * Each live API response is persisted as a SQLite snapshot for historical data.
 */
export async function getMarket(
  token: string,
  systemSymbol: string,
  waypointSymbol: string
): Promise<Market> {
  "use cache";
  cacheTag(`market-${waypointSymbol}`);
  cacheLife("minutes");

  const client = createApiClient(token);

  const { data, error } = await client.GET(
    "/systems/{systemSymbol}/waypoints/{waypointSymbol}/market",
    {
      params: { path: { systemSymbol, waypointSymbol } },
    }
  );

  if (error) {
    throw new Error(
      `Failed to fetch market at ${waypointSymbol}: ${JSON.stringify(error)}`
    );
  }

  // Persist snapshot for historical reference (best-effort — don't throw on failure)
  try {
    saveMarketSnapshot(data.data);
  } catch {
    // Non-fatal — live data is still returned
  }

  return data.data;
}
