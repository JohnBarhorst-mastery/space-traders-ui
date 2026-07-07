import type { components } from "@/lib/api/types";
import { BEACON_ROUTE_EMPTY_SLEEP_MS } from "@/lib/automation/fleet-config";
import type {
  AcquirePricingDataTaskMeta,
  PricingDataRouteTarget,
} from "@/lib/automation/types";

type ShipNavStatus = components["schemas"]["ShipNavStatus"];
type DesiredAcquirePricingDataStatus = Extract<ShipNavStatus, "DOCKED">;

export type AcquirePricingDataDecision =
  | {
      kind: "WAIT_IN_TRANSIT";
    }
  | {
      kind: "SLEEP";
      sleepMs: number;
    }
  | {
      kind: "TRAVEL";
      targetWaypoint: string;
    }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredAcquirePricingDataStatus;
    }
  | {
      kind: "ACQUIRE_PRICING_DATA";
      targetWaypoint: string;
      nextRouteIndex: number;
    };

export function decideAcquirePricingDataStep(params: {
  route: PricingDataRouteTarget[];
  routeIndex: number;
  shipWaypointSymbol: string;
  shipNavStatus: ShipNavStatus;
}): AcquirePricingDataDecision {
  const {
    route,
    routeIndex,
    shipWaypointSymbol,
    shipNavStatus,
  } = params;

  if (shipNavStatus === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  if (route.length === 0) {
    return {
      kind: "SLEEP",
      sleepMs: BEACON_ROUTE_EMPTY_SLEEP_MS,
    };
  }

  const normalizedIndex = ((routeIndex % route.length) + route.length) % route.length;
  const target = route[normalizedIndex];
  const targetWaypoint = target.waypointSymbol;

  if (shipWaypointSymbol !== targetWaypoint) {
    return {
      kind: "TRAVEL",
      targetWaypoint,
    };
  }

  if (shipNavStatus !== "DOCKED") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint,
      desiredStatus: "DOCKED",
    };
  }

  return {
    kind: "ACQUIRE_PRICING_DATA",
    targetWaypoint,
    nextRouteIndex: (normalizedIndex + 1) % route.length,
  };
}

export function shouldCompleteAcquirePricingDataSinglePass(
  meta: AcquirePricingDataTaskMeta,
  nextRouteIndex: number
): boolean {
  return meta.singlePass === true && meta.route.length > 0 && nextRouteIndex === 0;
}
