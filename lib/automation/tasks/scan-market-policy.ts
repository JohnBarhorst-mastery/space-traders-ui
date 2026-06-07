import type { components } from "@/lib/api/types";
import { MARKET_FRESHNESS_MS } from "@/lib/automation/fleet-config";

type ShipNavStatus = components["schemas"]["ShipNavStatus"];

export type ScanMarketDecision =
  | {
      kind: "SLEEP";
      sleepMs: number;
    }
  | {
      kind: "TRAVEL";
      targetWaypoint: string;
    }
  | {
      kind: "DOCK";
      targetWaypoint: string;
    }
  | {
      kind: "SCAN";
      targetWaypoint: string;
      nextRotationIndex: number;
    };

export function decideScanMarketStep(params: {
  waypointRotation: string[];
  rotationIndex: number;
  shipWaypointSymbol: string;
  shipNavStatus: ShipNavStatus;
  getSnapshotAge: (waypointSymbol: string) => number;
}): ScanMarketDecision {
  const {
    waypointRotation,
    rotationIndex,
    shipWaypointSymbol,
    shipNavStatus,
    getSnapshotAge,
  } = params;

  let targetWaypoint: string | null = null;
  let targetIndex = -1;
  let earliestRefreshMs = Infinity;

  for (let i = 0; i < waypointRotation.length; i++) {
    const idx = (rotationIndex + i) % waypointRotation.length;
    const waypointSymbol = waypointRotation[idx];
    const age = getSnapshotAge(waypointSymbol);

    if (age >= MARKET_FRESHNESS_MS) {
      targetWaypoint = waypointSymbol;
      targetIndex = idx;
      break;
    }

    const timeUntilStale = MARKET_FRESHNESS_MS - age;
    earliestRefreshMs = Math.min(earliestRefreshMs, timeUntilStale);
  }

  if (targetWaypoint === null || targetIndex < 0) {
    return {
      kind: "SLEEP",
      sleepMs: Number.isFinite(earliestRefreshMs) ? earliestRefreshMs : 0,
    };
  }

  if (shipWaypointSymbol !== targetWaypoint) {
    return {
      kind: "TRAVEL",
      targetWaypoint,
    };
  }

  if (shipNavStatus !== "DOCKED") {
    return {
      kind: "DOCK",
      targetWaypoint,
    };
  }

  return {
    kind: "SCAN",
    targetWaypoint,
    nextRotationIndex: (targetIndex + 1) % waypointRotation.length,
  };
}
