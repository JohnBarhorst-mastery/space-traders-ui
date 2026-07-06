import { NextResponse } from "next/server";

import { getDaemonState } from "@/lib/automation/daemon-state";
import { getAutomatedShips, getFleetTasksForShip, getShipRoleRow } from "@/lib/db/fleet";
import type { FleetTask } from "@/lib/automation/types";
import { ensureAutomationLoopRunning, isAutomationLoopRunning } from "@/lib/automation/automation-loop";

export async function GET() {
  try {
    const canAutoStart =
      process.env.NEXT_RUNTIME === "nodejs" &&
      process.env.AUTOMATION_ENABLED === "true" &&
      Boolean(process.env.SPACETRADERS_TOKEN);

    if (canAutoStart && !isAutomationLoopRunning()) {
      ensureAutomationLoopRunning();
    }

    const daemon = getDaemonState();
    const automatedShips = getAutomatedShips();

    const ships = [...automatedShips]
      .sort((a, b) => a.localeCompare(b))
      .map((shipSymbol) => {
        const roleRow = getShipRoleRow(shipSymbol);
        const tasks = getFleetTasksForShip(shipSymbol);
        const currentTask: FleetTask | null =
          tasks.find((t) => t.status === "IN_PROGRESS") ??
          tasks.find((t) => t.status === "ASSIGNED") ??
          null;

        return {
          shipSymbol,
          automationEnabled: roleRow?.automationEnabled ?? false,
          role: roleRow?.role ?? "IDLE",
          currentTask,
          idleTicks: roleRow?.idleTicks ?? 0,
          idleReasonCode: roleRow?.idleReason ?? null,
          lastFailureMessage: roleRow?.lastFailureMessage ?? null,
          failureCount: roleRow?.failureCount ?? 0,
          failureBackoffUntil: roleRow?.failureBackoffUntil ?? null,
        };
      });

    return NextResponse.json({ daemon, ships });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
