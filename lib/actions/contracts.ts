"use server";

import { updateTag } from "next/cache";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { getMyContracts as queryGetMyContracts } from "@/lib/api/queries/contracts";
import type { components } from "@/lib/api/types";

type Contract = components["schemas"]["Contract"];
type ShipCargo = components["schemas"]["ShipCargo"];
type Meta = components["schemas"]["Meta"];

function getToken(): string {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) throw new Error("SPACETRADERS_TOKEN is not set.");
  return token;
}

/**
 * Accept an offered contract.
 * Invalidates both contracts and agent caches (accepting pays out onAccepted credits).
 */
export async function acceptContract(
  contractId: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST(
    "/my/contracts/{contractId}/accept",
    { params: { path: { contractId } } }
  );

  if (error) return { error: formatApiError(error) };

  updateTag("my-contracts");
  updateTag("my-agent"); // credits change on accept (onAccepted payment)
  return {};
}

/**
 * Fulfill an accepted contract.
 * All delivery terms must already be satisfied server-side.
 * Invalidates contracts and agent (onFulfilled payment lands).
 */
export async function fulfillContract(
  contractId: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST(
    "/my/contracts/{contractId}/fulfill",
    { params: { path: { contractId } } }
  );

  if (error) return { error: formatApiError(error) };

  updateTag("my-contracts");
  updateTag("my-agent"); // credits change on fulfillment (onFulfilled payment)
  return {};
}

/**
 * Negotiate a new contract at the ship's current waypoint.
 * The ship must be at a waypoint with a faction present and not IN_TRANSIT.
 * The agent must have fewer than the max allowed contracts (currently 1).
 * On success, a new OFFERED contract is added — invalidates the contracts cache.
 */
export async function negotiateContract(
  shipSymbol: string
): Promise<{ error?: string }> {
  const client = createApiClient(getToken());

  const { error } = await client.POST(
    "/my/ships/{shipSymbol}/negotiate/contract",
    { params: { path: { shipSymbol } } }
  );

  if (error) return { error: formatApiError(error) };

  updateTag("my-contracts");
  return {};
}

/**
 * Deliver cargo to a contract at the ship's current docked waypoint.
 *
 * The ship must be DOCKED at the contract's delivery destination and have the
 * required trade good in its cargo. Delivered units are removed from the ship.
 *
 * Returns the refreshed contract and cargo on success so callers can decide
 * whether to continue mining or stop.
 */
export async function deliverCargo(
  contractId: string,
  shipSymbol: string,
  tradeSymbol: string,
  units: number
): Promise<{ contract?: Contract; cargo?: ShipCargo; error?: string }> {
  const client = createApiClient(getToken());

  const { data, error } = await client.POST(
    "/my/contracts/{contractId}/deliver",
    {
      params: { path: { contractId } },
      body: { shipSymbol, tradeSymbol, units },
    }
  );

  if (error) return { error: formatApiError(error) };

  updateTag("my-contracts");
  updateTag("my-ships"); // cargo changes after delivery

  return {
    contract: data.data.contract,
    cargo: data.data.cargo,
  };
}

/**
 * Fetch a subsequent page of contracts for client-side "load more".
 * Read-only — no cache invalidation needed.
 * Reuses the cached query function so repeated calls for the same page are free.
 */
export async function loadMoreContracts(
  page: number,
  limit: number
): Promise<{ data: Contract[]; meta: Meta }> {
  return queryGetMyContracts(getToken(), { page, limit });
}
