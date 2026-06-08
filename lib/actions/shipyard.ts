"use server";

import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";
import { safeRevalidateTag } from "@/lib/cache/safe-revalidate-tag";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { recordCreditEvent } from "@/lib/db/fleet";

type ShipType = components["schemas"]["ShipType"];

// ─── Shared response type ─────────────────────────────────────────────────────

type ActionResult = { error?: string };

function updateTag(tag: string): void {
  safeRevalidateTag(tag);
}

function getToken(): string {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) throw new Error("SPACETRADERS_TOKEN is not set");
  return token;
}

// ─── Purchase ─────────────────────────────────────────────────────────────────

/**
 * Purchase a new ship at a shipyard waypoint.
 * A ship you own must be present at the waypoint.
 * Deducts purchasePrice from agent credits.
 */
export async function purchaseShip(
  shipType: ShipType,
  waypointSymbol: string
): Promise<ActionResult> {
  try {
    const client = createApiClient(getToken());
    const { data, error } = await client.POST("/my/ships", {
      body: { shipType, waypointSymbol },
    });
    if (error) return { error: formatApiError(error) };

    const { resetDate } = await getServerResetDate();
    recordCreditEvent({
      resetDate: resetDate.toISOString(),
      shipSymbol: data.data.ship.symbol,
      eventType: "PURCHASE",
      tradeSymbol: data.data.transaction.shipType,
      units: 1,
      creditDelta: -data.data.transaction.price,
      creditsAfter: data.data.agent.credits,
      waypointSymbol: data.data.transaction.waypointSymbol,
    });

    updateTag("my-ships");
    updateTag("my-agent");
    updateTag(`shipyard-${waypointSymbol}`);
    return {};
  } catch (e) {
    return { error: formatApiError(e) };
  }
}

// ─── Repair ───────────────────────────────────────────────────────────────────

/**
 * Repair a ship at its current shipyard.
 * Ship must be DOCKED at a SHIPYARD waypoint.
 * Charges repairCost credits; restores all component conditions to 1.0.
 */
export async function repairShip(shipSymbol: string): Promise<ActionResult> {
  try {
    const client = createApiClient(getToken());
    const { error } = await client.POST("/my/ships/{shipSymbol}/repair", {
      params: { path: { shipSymbol } },
      // No body required
    });
    if (error) return { error: formatApiError(error) };
    updateTag("my-ships");
    updateTag("my-agent");
    return {};
  } catch (e) {
    return { error: formatApiError(e) };
  }
}

// ─── Scrap ────────────────────────────────────────────────────────────────────

/**
 * Scrap a ship at its current shipyard.
 * Ship must be DOCKED at a SHIPYARD waypoint.
 * Ship is permanently destroyed; scrap value added to agent credits.
 */
export async function scrapShip(shipSymbol: string): Promise<ActionResult> {
  try {
    const client = createApiClient(getToken());
    const { error } = await client.POST("/my/ships/{shipSymbol}/scrap", {
      params: { path: { shipSymbol } },
    });
    if (error) return { error: formatApiError(error) };
    updateTag("my-ships");
    updateTag("my-agent");
    return {};
  } catch (e) {
    return { error: formatApiError(e) };
  }
}

// ─── Mounts ───────────────────────────────────────────────────────────────────

/**
 * Install a mount from the ship's cargo hold onto the ship.
 * Ship must be DOCKED at a SHIPYARD waypoint.
 * Charges modificationsFee per mount.
 */
export async function installMount(
  shipSymbol: string,
  mountSymbol: string
): Promise<ActionResult> {
  try {
    const client = createApiClient(getToken());
    const { error } = await client.POST("/my/ships/{shipSymbol}/mounts/install", {
      params: { path: { shipSymbol } },
      body: { symbol: mountSymbol },
    });
    if (error) return { error: formatApiError(error) };
    updateTag("my-ships");
    updateTag("my-agent");
    return {};
  } catch (e) {
    return { error: formatApiError(e) };
  }
}

/**
 * Remove a mount from a ship back into its cargo hold.
 * Ship must be DOCKED at a SHIPYARD waypoint.
 * Charges modificationsFee per mount.
 */
export async function removeMount(
  shipSymbol: string,
  mountSymbol: string
): Promise<ActionResult> {
  try {
    const client = createApiClient(getToken());
    const { error } = await client.POST("/my/ships/{shipSymbol}/mounts/remove", {
      params: { path: { shipSymbol } },
      body: { symbol: mountSymbol },
    });
    if (error) return { error: formatApiError(error) };
    updateTag("my-ships");
    updateTag("my-agent");
    return {};
  } catch (e) {
    return { error: formatApiError(e) };
  }
}

// ─── Modules ──────────────────────────────────────────────────────────────────

/**
 * Install a module from the ship's cargo hold into the ship.
 * Ship must be DOCKED at a SHIPYARD waypoint.
 * Charges modificationsFee per slot the module occupies.
 */
export async function installModule(
  shipSymbol: string,
  moduleSymbol: string
): Promise<ActionResult> {
  try {
    const client = createApiClient(getToken());
    const { error } = await client.POST(
      "/my/ships/{shipSymbol}/modules/install",
      {
        params: { path: { shipSymbol } },
        body: { symbol: moduleSymbol },
      }
    );
    if (error) return { error: formatApiError(error) };
    updateTag("my-ships");
    updateTag("my-agent");
    return {};
  } catch (e) {
    return { error: formatApiError(e) };
  }
}

/**
 * Remove a module from a ship back into its cargo hold.
 * Ship must be DOCKED at a SHIPYARD waypoint.
 * Charges modificationsFee per slot the module occupies.
 */
export async function removeModule(
  shipSymbol: string,
  moduleSymbol: string
): Promise<ActionResult> {
  try {
    const client = createApiClient(getToken());
    const { error } = await client.POST(
      "/my/ships/{shipSymbol}/modules/remove",
      {
        params: { path: { shipSymbol } },
        body: { symbol: moduleSymbol },
      }
    );
    if (error) return { error: formatApiError(error) };
    updateTag("my-ships");
    updateTag("my-agent");
    return {};
  } catch (e) {
    return { error: formatApiError(e) };
  }
}
