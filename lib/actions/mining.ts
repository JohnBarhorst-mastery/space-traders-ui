"use server";

import {
  createMiningJob,
  getActiveMiningJob,
  incrementJobExtractions,
  stopMiningJobById,
  updateMiningJobPhase,
} from "@/lib/db/mining-jobs";
import { getSystemWaypoints } from "@/lib/api/queries/systems";
import { getMyShip } from "@/lib/api/queries/ships";
import { findBestMiningWaypoint } from "@/lib/mining-utils";

function getToken(): string {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) throw new Error("SPACETRADERS_TOKEN is not set.");
  return token;
}

/**
 * Start an auto-extract job for a ship.
 *
 * Fails if a running job already exists for the ship — the caller should
 * stop it first (or the UI should prevent starting a second one).
 *
 * When contractId + deliverSymbol are provided, the loop will also:
 *   1. Validate that there is a waypoint in the system with the required
 *      deposit trait and store it as `targetWaypoint` on the job.
 *   2. Stop once the target good accumulates enough to satisfy the delivery
 *      term.  The required quantity is always read live from the API (not
 *      stored here) so partial deliveries during a run are reflected.
 *
 * Returns an error when no suitable waypoint exists in the system — the
 * caller surfaces this in the AutoExtractPanel error state.
 */
export async function startMiningJob(
  shipSymbol: string,
  params: {
    contractId?: string;
    deliverSymbol?: string;
  } = {}
): Promise<{ jobId?: number; error?: string }> {
  const existing = getActiveMiningJob(shipSymbol);
  if (existing) {
    return { error: "A mining job is already running for this ship." };
  }

  // Always fetch ship + system waypoints so we can find the target waypoint,
  // regardless of whether a contract delivery symbol was provided.
  const ship = await getMyShip(getToken(), shipSymbol);
  const systemSymbol = ship.nav.systemSymbol;

  const { data: waypoints } = await getSystemWaypoints(
    getToken(),
    systemSymbol
  );

  const currentWp = waypoints.find(
    (w) => w.symbol === ship.nav.waypointSymbol
  );
  const shipX = currentWp?.x ?? 0;
  const shipY = currentWp?.y ?? 0;

  // With deliverSymbol → find best waypoint for that specific deposit trait.
  // Without deliverSymbol → empty string hits the "any extractable waypoint"
  // fallback in waypointHasDeposit, so we get the nearest asteroid/field.
  const best = findBestMiningWaypoint(
    waypoints,
    params.deliverSymbol ?? "",
    shipX,
    shipY
  );

  if (!best) {
    return {
      error: params.deliverSymbol
        ? `No extractable waypoint with ${params.deliverSymbol} deposits found in system ${systemSymbol}.`
        : `No extractable waypoint found in system ${systemSymbol}.`,
    };
  }

  const targetWaypoint = best.symbol;

  const job = createMiningJob({
    shipSymbol,
    contractId: params.contractId,
    deliverSymbol: params.deliverSymbol,
    targetWaypoint,
  });

  return { jobId: job.id };
}

/**
 * Stop a running mining job.
 * Safe to call on an already-stopped job (idempotent).
 */
export async function stopMiningJob(jobId: number): Promise<void> {
  stopMiningJobById(jobId);
}

/**
 * Increment the extraction counter for a job.
 * Called by the client after each successful extraction so the count
 * persists across browser reloads.
 */
export async function recordExtraction(jobId: number): Promise<void> {
  incrementJobExtractions(jobId);
}

/**
 * Update the loop phase of a running job.
 * 'mining'    — ship is extracting at the target waypoint
 * 'delivering' — ship is navigating to / delivering at the contract destination
 */
export async function setMiningJobPhase(
  jobId: number,
  phase: "mining" | "delivering"
): Promise<void> {
  updateMiningJobPhase(jobId, phase);
}
