import "server-only";

import { FleetOrchestrator } from "@/lib/automation/fleet-orchestrator";
import {
  getDaemonState,
  recordTickComplete,
  recordDaemonError,
  isStopRequested,
  clearStopRequest,
} from "@/lib/automation/daemon-state";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { TickContext } from "@/lib/automation/types";

// ─── Constants ────────────────────────────────────────────────────────────────

/** Milliseconds between successful orchestrator ticks. */
const TICK_INTERVAL_MS = 5_000;

/** Backoff after a tick error — longer than TICK_INTERVAL to avoid hammering. */
const ERROR_BACKOFF_MS = 15_000;

/** Max ships per page. Fleets beyond 20 ships are a v2 concern. */
const SHIPS_PAGE_LIMIT = 20;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Main loop ────────────────────────────────────────────────────────────────

/**
 * Main automation loop. Runs forever until a stop is requested via
 * requestStop() from daemon-state.ts.
 *
 * Each tick:
 *   1. Check stop flag — exit cleanly if set.
 *   2. Skip orchestrator tick if daemon is paused (ships sit idle).
 *   3. Read token from environment; throw if missing.
 *   4. Fetch server reset date (cached in globalThis; rarely hits the network).
 *   5. Fetch all ships in one GET /my/ships call.
 *   6. Run FleetOrchestrator.tick(ships).
 *   7. Record tick complete and sleep TICK_INTERVAL_MS.
 *
 * On error: log, record error on DaemonState, sleep ERROR_BACKOFF_MS, then
 * retry. The loop never exits due to errors — only due to requestStop().
 */
export async function runAutomationLoop(): Promise<void> {
  console.log("[automation] Loop started.");

  // eslint-disable-next-line no-constant-condition
  while (true) {
    // ── 1. Stop check ──────────────────────────────────────────────────────
    if (isStopRequested()) {
      clearStopRequest();
      console.log("[automation] Stop requested — loop exiting cleanly.");
      return;
    }

    // ── 2. Pause check ────────────────────────────────────────────────────
    const daemonState = getDaemonState();
    if (daemonState.status === "paused") {
      await sleep(TICK_INTERVAL_MS);
      continue;
    }

    // ── 3–7. Tick ─────────────────────────────────────────────────────────
    try {
      const token = process.env.SPACETRADERS_TOKEN;
      if (!token) {
        throw new Error(
          "SPACETRADERS_TOKEN is not set — automation cannot run."
        );
      }

      // Reset date is cached on globalThis after the first network fetch.
      const { resetDate } = await getServerResetDate();
      const ctx: TickContext = { token, resetDate };

      // Single-page ship fetch. One GET per tick regardless of fleet size.
      const client = createApiClient(token);
      const { data, error } = await client.GET("/my/ships", {
        params: { query: { page: 1, limit: SHIPS_PAGE_LIMIT } },
      });
      if (error) {
        throw new Error(`GET /my/ships failed: ${formatApiError(error)}`);
      }

      const ships = data.data;
      if (ships.length === 0) {
        // No ships registered yet — nothing to orchestrate.
        await sleep(TICK_INTERVAL_MS);
        continue;
      }

      await new FleetOrchestrator(ctx).tick(ships);
      recordTickComplete();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[automation] Tick error:", message);
      recordDaemonError(message);
      // Backoff before retrying to avoid hammering a broken endpoint.
      await sleep(ERROR_BACKOFF_MS);
      continue;
    }

    await sleep(TICK_INTERVAL_MS);
  }
}
