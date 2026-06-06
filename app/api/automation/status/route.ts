import { NextResponse } from "next/server";

import { getDaemonState } from "@/lib/automation/daemon-state";
import { getAutomatedShips, getFleetTasksForShip, getShipRoleRow } from "@/lib/db/fleet";
import type { ShipRole, FleetTask } from "@/lib/automation/types";

export async function GET() {
  try {
    const daemon = getDaemonState();
    const automatedShips = getAutomatedShips();

    const ships = automatedShips.map((shipSymbol) => {
      const roleRow = getShipRoleRow(shipSymbol);
      const tasks = getFleetTasksForShip(shipSymbol);
      const currentTask: FleetTask | null =
        tasks.find((t) => t.status === "IN_PROGRESS") ??
        tasks.find((t) => t.status === "ASSIGNED") ??
        null;
      return {
        shipSymbol,
        automationEnabled: roleRow?.automationEnabled ?? false,
        role: (roleRow?.role ?? "IDLE") as ShipRole,
        currentTask,
      };
    });

    return NextResponse.json({ daemon, ships });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
