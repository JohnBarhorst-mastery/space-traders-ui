import { NextResponse } from "next/server";

import { getDaemonState } from "@/lib/automation/daemon-state";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import {
  ensureShipRoleDefaults,
  getFleetTasksForShip,
  getShipRoleRow,
} from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import type { FleetTask } from "@/lib/automation/types";
import type { components } from "@/lib/api/types";
import { ensureAutomationLoopRunning, isAutomationLoopRunning } from "@/lib/automation/automation-loop";

type Ship = components["schemas"]["Ship"];

const SHIPS_PAGE_LIMIT = 20;

async function fetchAllShips(token: string): Promise<Ship[]> {
  const client = createApiClient(token);
  let page = 1;
  const allShips: Ship[] = [];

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

  return allShips;
}

function hasNonFuelCargo(ship: Ship): boolean {
  return ship.cargo.inventory.some((item) => item.symbol !== "FUEL" && item.units > 0);
}

function formatSleepReason(nextTickAt: number, now: number): string | null {
  if (nextTickAt <= now) return null;
  const seconds = Math.ceil((nextTickAt - now) / 1000);
  return `sleeping ${seconds}s until next tick`;
}

function getIdleReason(params: {
  ship: Ship;
  automationEnabled: boolean;
  currentTask: FleetTask | null;
  nextTickAt: number;
  hasWaypointCache: boolean;
  now: number;
}): string | null {
  const {
    ship,
    automationEnabled,
    currentTask,
    nextTickAt,
    hasWaypointCache,
    now,
  } = params;

  if (!automationEnabled) return "automation disabled";

  const sleepReason = formatSleepReason(nextTickAt, now);
  if (sleepReason) return sleepReason;

  if (currentTask) return null;

  if (!hasWaypointCache) {
    return `waiting for ${ship.nav.systemSymbol} waypoint cache`;
  }

  if (hasNonFuelCargo(ship)) {
    return "idle with cargo (awaiting sell or jettison fallback)";
  }

  if (ship.cargo.capacity <= 0) {
    return "no cargo capacity for assignments";
  }

  return "idle awaiting trade route assignment";
}

function describeIdleReasonCode(code: string | null): string | null {
  switch (code) {
    case "BEACON_UNASSIGNED":
      return "beacon waiting for waypoint assignment";
    case "HAULER_WAITING_PICKUP":
      return "large-cargo ship waiting for trade routes";
    case "NO_CARGO_CAPACITY":
      return "no cargo capacity for assignments";
    case "NO_WAYPOINT_CACHE":
      return "waiting for system waypoint cache";
    case "NO_ASSIGNMENT":
      return "no viable assignment this pass";
    case "TASK_BACKOFF":
      return "cooling down after repeated task failures";
    default:
      return null;
  }
}

export async function GET() {
  try {
    const canAutoStart =
      process.env.NEXT_RUNTIME === "nodejs" &&
      process.env.AUTOMATION_ENABLED === "true" &&
      Boolean(process.env.SPACETRADERS_TOKEN);

    if (canAutoStart && !isAutomationLoopRunning()) {
      ensureAutomationLoopRunning();
    }

    const token = process.env.SPACETRADERS_TOKEN;
    if (!token) {
      return NextResponse.json(
        { error: "SPACETRADERS_TOKEN is not set." },
        { status: 500 }
      );
    }

    const ships = await fetchAllShips(token);
    ensureShipRoleDefaults(ships.map((ship) => ship.symbol));
    const daemon = getDaemonState();
    const { resetDate } = await getServerResetDate();

    const systems = new Set(ships.map((ship) => ship.nav.systemSymbol));
    const hasWaypointCacheBySystem = new Map<string, boolean>();
    for (const systemSymbol of systems) {
      const cached = getCachedSystemWaypoints(systemSymbol, resetDate);
      hasWaypointCacheBySystem.set(systemSymbol, cached !== null);
    }

    const now = Date.now();

    const liveShips = ships.map((ship) => {
      const roleRow = getShipRoleRow(ship.symbol);
      const tasks = getFleetTasksForShip(ship.symbol);

      const currentTask: FleetTask | null =
        tasks.find((t) => t.status === "IN_PROGRESS") ??
        tasks.find((t) => t.status === "ASSIGNED") ??
        null;

      const automationEnabled = roleRow?.automationEnabled ?? false;
      const nextTickAt = roleRow?.nextTickAt ?? 0;
      const idleTicks = roleRow?.idleTicks ?? 0;
      const idleReasonCode = roleRow?.idleReason ?? null;
      const idleSince = roleRow?.idleSince ?? null;
      const lastFailureKey = roleRow?.lastFailureKey ?? null;
      const lastFailureMessage = roleRow?.lastFailureMessage ?? null;
      const failureCount = roleRow?.failureCount ?? 0;
      const lastFailureAt = roleRow?.lastFailureAt ?? null;
      const failureBackoffUntil = roleRow?.failureBackoffUntil ?? null;
      const failureBackoffRemainingSeconds =
        failureBackoffUntil && failureBackoffUntil > now
          ? Math.ceil((failureBackoffUntil - now) / 1000)
          : 0;
      const hasWaypointCache =
        hasWaypointCacheBySystem.get(ship.nav.systemSymbol) ?? false;

      const automationRole = roleRow?.role ?? "IDLE";

      const computedIdleReason = getIdleReason({
        ship,
        automationEnabled,
        currentTask,
        nextTickAt,
        hasWaypointCache,
        now,
      });
      const automationIdleReason =
        describeIdleReasonCode(idleReasonCode) ?? computedIdleReason;

      return {
        ship,
        automationEnabled,
        automationRole,
        currentTask,
        idleTicks,
        idleReasonCode,
        idleSince,
        automationIdleReason,
        lastFailureKey,
        lastFailureMessage,
        failureCount,
        lastFailureAt,
        failureBackoffUntil,
        failureBackoffRemainingSeconds,
      };
    });

    return NextResponse.json({
      daemon,
      ships: liveShips,
      updatedAt: Date.now(),
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
