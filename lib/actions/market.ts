"use server";

import { updateTag } from "next/cache";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { recordCreditEvent } from "@/lib/db/fleet";

type TradeSymbol = components["schemas"]["TradeSymbol"];

function getToken(): string {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) throw new Error("SPACETRADERS_TOKEN is not set.");
  return token;
}

/**
 * Purchase cargo from the market at the ship's current docked waypoint.
 * The ship must be DOCKED at a waypoint with the Marketplace trait.
 * Units are capped at tradeVolume per transaction by the API.
 */
export async function purchaseCargo(
  shipSymbol: string,
  tradeSymbol: TradeSymbol,
  units: number
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { data, error } = await client.POST(
    "/my/ships/{shipSymbol}/purchase",
    {
      params: { path: { shipSymbol } },
      body: { symbol: tradeSymbol, units },
    }
  );

  if (error) return { error: formatApiError(error) };

  const { resetDate } = await getServerResetDate();
  recordCreditEvent({
    resetDate: resetDate.toISOString(),
    shipSymbol,
    eventType: "PURCHASE",
    tradeSymbol,
    units,
    creditDelta: -data.data.transaction.totalPrice,
    creditsAfter: data.data.agent.credits,
    waypointSymbol: data.data.transaction.waypointSymbol,
  });

  updateTag("my-ships");
  updateTag("my-agent"); // credits change
  updateTag(`market-${data.data.transaction.waypointSymbol}`);
  return {};
}

/**
 * Sell cargo from a ship to the market at its current docked waypoint.
 * The ship must be DOCKED at a waypoint with the Marketplace trait.
 * Units are capped at tradeVolume per transaction by the API.
 */
export async function sellCargo(
  shipSymbol: string,
  tradeSymbol: TradeSymbol,
  units: number
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { data, error } = await client.POST("/my/ships/{shipSymbol}/sell", {
    params: { path: { shipSymbol } },
    body: { symbol: tradeSymbol, units },
  });

  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  updateTag("my-agent"); // credits change
  updateTag(`market-${data.data.transaction.waypointSymbol}`);
  return {};
}
