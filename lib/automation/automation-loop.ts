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
import {
  makePlanContext,
  type TickSnapshot,
} from "@/lib/automation/tick-context";
import type { components } from "@/lib/api/types";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getSettings } from "@/lib/settings";
import { getShipRoleRow } from "@/lib/db/fleet";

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
 * Each tick follows the strict `Snapshot → Plan → Execute` discipline
 * documented in `.opencode/plans/phase-separated-tick-refactor.md`:
 *
 *   1. Check stop flag — exit cleanly if set.
 *   2. Skip orchestrator tick if daemon is paused.
 *   3. Read token, resetDate, settings.
 *   4. **Snapshot**: fetch `/my/ships` (all pages) + `/my/agent`, then record
 *      which ships were busy at the top of the tick.
 *   5. Build a `PlanContext` from the snapshot and hand it to the
 *      `FleetOrchestrator`. The orchestrator internally transitions to
 *      `ExecuteContext` when it enters the Execute phase.
 *   6. Record tick complete and sleep TICK_INTERVAL_MS.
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

    // ── 3–6. Tick ─────────────────────────────────────────────────────────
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

      // ── Global automation setting check ──────────────────────────────────
      // The daemon keeps running so it can resume quickly, but skips the
      // orchestrator tick when the user has disabled automation in Settings.
      if (!settings.daemon.automationEnabled) {
        await sleep(TICK_INTERVAL_MS);
        continue;
      }

      // ── Snapshot: fetch fresh state from the API ────────────────────────
      const client = createApiClient(token);

      // Paginated ship fetch — collects all ships across pages.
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

      // Fetch agent once per tick — consolidates the three inline /my/agent
      // GETs that previously lived in purchase.ts, expansion-trigger.ts, and
      // trader-assignment. Plan phases now read `ctx.snapshot.agent.credits`.
      const { data: agentData, error: agentError } = await client.GET(
        "/my/agent"
      );
      if (agentError) {
        throw new Error(`GET /my/agent failed: ${formatApiError(agentError)}`);
      }

      // Record which ships were busy (had a currentTaskId) at the top of this
      // tick. `assignIdleShips` uses this to enforce "top-of-tick idle"
      // semantics — ships that become idle mid-tick don't get reassigned
      // until the NEXT tick's fresh snapshot.
      const topOfTickBusyShips = new Set<string>();
      for (const ship of ships) {
        if (getShipRoleRow(ship.symbol)?.currentTaskId != null) {
          topOfTickBusyShips.add(ship.symbol);
        }
      }

      const snapshot: TickSnapshot = {
        ships,
        agent: agentData.data,
        topOfTickBusyShips,
      };

      // ── Plan + Execute: hand off to the orchestrator ────────────────────
      const planCtx = makePlanContext({
        token,
        resetDate,
        settings,
        snapshot,
        onContractStateChanged: bumpContractsStateVersion,
      });

      await new FleetOrchestrator(planCtx).tick(ships);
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
