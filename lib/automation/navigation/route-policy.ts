import type { components } from "@/lib/api/types";
import type { TaskRouteState } from "@/lib/automation/types";

type ShipNavStatus = components["schemas"]["ShipNavStatus"];
type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];
type DesiredRouteStatus = Extract<ShipNavStatus, "IN_ORBIT" | "DOCKED">;

export type RouteDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "PLAN_ROUTE"; destinationWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredRouteStatus;
    }
  | {
      kind: "SET_FLIGHT_MODE";
      flightMode: ShipNavFlightMode;
    }
  | {
      kind: "NAVIGATE";
      waypointSymbol: string;
    }
  | {
      kind: "REFUEL";
      waypointSymbol: string;
    }
  | {
      kind: "ARRIVED";
      atDestination: boolean;
      nextLegIndex: number | null;
    }
  | {
      kind: "FAIL_BLOCKED";
      reason: string;
    };

export function decideRouteStep(params: {
  shipWaypointSymbol: string;
  shipNavStatus: ShipNavStatus;
  shipFlightMode: ShipNavFlightMode;
  shipFuelCurrent: number;
  shipFuelCapacity: number;
  destinationWaypoint: string;
  routeState?: TaskRouteState;
}): RouteDecision {
  const {
    shipWaypointSymbol,
    shipNavStatus,
    shipFlightMode,
    shipFuelCurrent,
    shipFuelCapacity,
    destinationWaypoint,
    routeState,
  } = params;

  if (shipNavStatus === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  if (shipWaypointSymbol === destinationWaypoint) {
    return { kind: "ARRIVED", atDestination: true, nextLegIndex: null };
  }

  if (
    !routeState ||
    routeState.destinationWaypoint !== destinationWaypoint ||
    !Array.isArray(routeState.legs) ||
    routeState.legs.length === 0 ||
    routeState.legIndex < 0 ||
    routeState.legIndex >= routeState.legs.length
  ) {
    return { kind: "PLAN_ROUTE", destinationWaypoint };
  }

  const leg = routeState.legs[routeState.legIndex];

  // ── Plan-vs-execute reconciliation guards ─────────────────────────────────
  //
  // The unified planner produces a Route at PLAN_ROUTE time using the ship's
  // fuel snapshot then. By the time we execute this leg, fuel may have
  // dropped (partial refuel at a prior stop, stale snapshot) or risen
  // (refueled elsewhere). Reconcile before firing /navigate.
  //
  // Order matters: check "truly stuck" (0 fuel) first — no plan can survive
  // that — then affordability of the current leg, then the DRIFT-upgrade
  // opportunity.

  // Guard 1: truly out of fuel. Even DRIFT costs 1 unit; anything less means
  // the ship can't fire /navigate at all. Fail the task so the orchestrator
  // can escalate (scrap, tow, manual intervention) rather than looping on
  // guaranteed 4203s.
  if (
    shipFuelCurrent < 1 &&
    shipFuelCapacity > 0 &&
    shipWaypointSymbol !== leg.waypointSymbol
  ) {
    return {
      kind: "FAIL_BLOCKED",
      reason: `ship out of fuel at ${shipWaypointSymbol}`,
    };
  }

  // Guard 2: this leg is no longer affordable in its planned mode. Replan
  // so the planner can insert a refuel stop, downgrade the mode, or (as a
  // last resort) drop to DRIFT for this hop.
  if (
    shipWaypointSymbol !== leg.waypointSymbol &&
    leg.fuelCost !== undefined &&
    leg.fuelCost > shipFuelCurrent
  ) {
    return { kind: "PLAN_ROUTE", destinationWaypoint };
  }

  // Guard 3 (existing DRIFT-upgrade): if the planned leg is DRIFT but the
  // ship now has more fuel than when the route was planned, a CRUISE route
  // may have become viable — replan.
  if (
    leg.flightMode === "DRIFT" &&
    routeState.fuelAtPlanTime !== undefined &&
    shipFuelCurrent > routeState.fuelAtPlanTime
  ) {
    return { kind: "PLAN_ROUTE", destinationWaypoint };
  }

  if (shipWaypointSymbol === leg.waypointSymbol) {
    if (leg.legType === "REFUEL_STOP") {
      if (shipNavStatus !== "DOCKED") {
        return {
          kind: "ENSURE_POSTURE",
          targetWaypoint: leg.waypointSymbol,
          desiredStatus: "DOCKED",
        };
      }

      if (shipFuelCapacity > 0 && shipFuelCurrent < shipFuelCapacity) {
        return {
          kind: "REFUEL",
          waypointSymbol: leg.waypointSymbol,
        };
      }

      // Tank is full — but replan the remainder rather than trusting the
      // rest of the pre-computed plan verbatim. Two reasons:
      //  1. If we got here with a partial refuel (market undersold us and
      //     we max'd it out), continuing the pre-computed plan may hit an
      //     unaffordable leg later.
      //  2. Even with a full tank, the current graph may have changed
      //     (new fuel intel, cache invalidation) — a fresh plan is cheap.
      //
      // If the ship is currently at the final destination this returns
      // immediately as ARRIVED via the top-of-function check. Otherwise a
      // fresh PLAN_ROUTE reasons about actual fuel + graph state.
      return { kind: "PLAN_ROUTE", destinationWaypoint };
    }

    if (leg.legType === "NAVIGATE") {
      const nextLegIndex = routeState.legIndex + 1;
      const hasNextLeg = nextLegIndex < routeState.legs.length;
      const atDestination =
        leg.waypointSymbol === destinationWaypoint || !hasNextLeg;
      return {
        kind: "ARRIVED",
        atDestination,
        nextLegIndex: atDestination ? null : nextLegIndex,
      };
    }

    return {
      kind: "FAIL_BLOCKED",
      reason: `unknown leg type ${(leg as { legType?: string }).legType ?? "UNKNOWN"}`,
    };
  }

  if (shipNavStatus === "DOCKED") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint: shipWaypointSymbol,
      desiredStatus: "IN_ORBIT",
    };
  }

  if (shipFlightMode !== leg.flightMode) {
    return {
      kind: "SET_FLIGHT_MODE",
      flightMode: leg.flightMode,
    };
  }

  return {
    kind: "NAVIGATE",
    waypointSymbol: leg.waypointSymbol,
  };
}
