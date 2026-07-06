import "server-only";

import {
  clearStopRequest,
  getDaemonState,
  isStopRequested,
  recordDaemonError,
  recordTickComplete,
} from "@/lib/automation/daemon-state";

import { FleetOrchestrator } from "@/lib/automation/fleet-orchestrator";
import { createAutomationLogger } from "@/lib/automation/logger";
import type { TickContext } from "@/lib/automation/types";
import type { components } from "@/lib/api/types";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getSettings } from "@/lib/settings";

const globalForAutomationLoop = globalThis as unknown as {
  _automationLoopRunning: boolean | undefined;
  _contractsStateVersion: number | undefined;
};

const automationLogger = createAutomationLogger("automation");

function bumpContractsStateVersion(): void {
  globalForAutomationLoop._contractsStateVersion =
    (globalForAutomationLoop._contractsStateVersion ?? 0) + 1;
}

export function isAutomationLoopRunning(): boolean {
  return globalForAutomationLoop._automationLoopRunning === true;
}

export function ensureAutomationLoopRunning(): void {
  if (isAutomationLoopRunning()) return;

  globalForAutomationLoop._automationLoopRunning = true;
  runAutomationLoop()
    .catch((err) => {
      automationLogger.error("Loop crashed unexpectedly", undefined, err);
    })
    .finally(() => {
      globalForAutomationLoop._automationLoopRunning = false;
    });
}

// ─── Constants ────────────────────────────────────────────────────────────────

/** Milliseconds between successful orchestrator ticks. */
const TICK_INTERVAL_MS = 5_000;

/** Backoff after a tick error — longer than TICK_INTERVAL to avoid hammering. */
const ERROR_BACKOFF_MS = 15_000;

/** Max ships per page (API maximum). */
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
 *   5. Fetch all ships with paginated GET /my/ships calls.
 *   6. Run FleetOrchestrator.tick(ships).
 *   7. Record tick complete and sleep TICK_INTERVAL_MS.
 *
 * On error: log, record error on DaemonState, sleep ERROR_BACKOFF_MS, then
 * retry. The loop never exits due to errors — only due to requestStop().
 */
export async function runAutomationLoop(): Promise<void> {
  automationLogger.info("Loop started");

  while (true) {
    // ── 1. Stop check ──────────────────────────────────────────────────────
    if (isStopRequested()) {
      clearStopRequest();
      automationLogger.info("Stop requested - loop exiting cleanly");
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
          "SPACETRADERS_TOKEN is not set — automation cannot run.",
        );
      }

      // Reset date is cached on globalThis after the first network fetch.
      const { resetDate } = await getServerResetDate();
      // Settings are read from SQLite once per tick so changes take effect
      // on the next iteration without restarting the server.
      const settings = getSettings();

      // ── 2b. Global automation setting check ──────────────────────────────
      // The daemon keeps running so it can resume quickly, but skips the
      // orchestrator tick when the user has disabled automation in Settings.
      if (!settings.daemon.automationEnabled) {
        await sleep(TICK_INTERVAL_MS);
        continue;
      }

      const ctx: TickContext = {
        token,
        resetDate,
        settings,
        onContractStateChanged: bumpContractsStateVersion,
      };

      // Paginated ship fetch — collects all ships across pages.
      const client = createApiClient(token);
      let page = 1;
      const allShips: components["schemas"]["Ship"][] = [];

      while (true) {
        const { data, error } = await client.GET("/my/ships", {
          params: { query: { page, limit: SHIPS_PAGE_LIMIT } },
        });
        if (error) {
          throw new Error(`GET /my/ships failed: ${formatApiError(error)}`);
        }
        allShips.push(...data.data);
        if (allShips.length >= data.meta.total) break;
        page++;
      }

      const ships = allShips;
      if (ships.length === 0) {
        // No ships registered yet — nothing to orchestrate.
        await sleep(TICK_INTERVAL_MS);
        continue;
      }

      await new FleetOrchestrator(ctx).tick(ships);
      recordTickComplete();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      automationLogger.error("Tick error", { message });
      recordDaemonError(message);
      // Backoff before retrying to avoid hammering a broken endpoint.
      await sleep(ERROR_BACKOFF_MS);
      continue;
    }

    await sleep(TICK_INTERVAL_MS);
  }
}
