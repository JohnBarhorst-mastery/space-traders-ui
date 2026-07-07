import { describe, expect, it } from "vitest";

import { BEACON_ROUTE_EMPTY_SLEEP_MS } from "@/lib/automation/fleet-config";
import { decideAcquirePricingDataStep } from "@/lib/automation/tasks/scan-market-policy";

describe("decideAcquirePricingDataStep", () => {
  it("waits while in transit", () => {
    const decision = decideAcquirePricingDataStep({
      route: [{ waypointSymbol: "A", hasMarket: true, hasShipyard: false }],
      routeIndex: 0,
      shipWaypointSymbol: "A",
      shipNavStatus: "IN_TRANSIT",
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("sleeps when route is empty", () => {
    const decision = decideAcquirePricingDataStep({
      route: [],
      routeIndex: 0,
      shipWaypointSymbol: "X1-TEST-A1",
      shipNavStatus: "IN_ORBIT",
    });

    expect(decision).toEqual({ kind: "SLEEP", sleepMs: BEACON_ROUTE_EMPTY_SLEEP_MS });
  });

  it("travels to route index waypoint", () => {
    const decision = decideAcquirePricingDataStep({
      route: [
        { waypointSymbol: "A", hasMarket: true, hasShipyard: false },
        { waypointSymbol: "B", hasMarket: false, hasShipyard: true },
        { waypointSymbol: "C", hasMarket: true, hasShipyard: true },
      ],
      routeIndex: 1,
      shipWaypointSymbol: "A",
      shipNavStatus: "IN_ORBIT",
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "B" });
  });

  it("docks when already at target waypoint but not docked", () => {
    const decision = decideAcquirePricingDataStep({
      route: [
        { waypointSymbol: "A", hasMarket: true, hasShipyard: true },
        { waypointSymbol: "B", hasMarket: true, hasShipyard: false },
      ],
      routeIndex: 0,
      shipWaypointSymbol: "A",
      shipNavStatus: "IN_ORBIT",
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "A",
      desiredStatus: "DOCKED",
    });
  });

  it("acquires pricing data and advances route index", () => {
    const decision = decideAcquirePricingDataStep({
      route: [
        { waypointSymbol: "A", hasMarket: true, hasShipyard: false },
        { waypointSymbol: "B", hasMarket: false, hasShipyard: true },
        { waypointSymbol: "C", hasMarket: true, hasShipyard: true },
      ],
      routeIndex: 2,
      shipWaypointSymbol: "C",
      shipNavStatus: "DOCKED",
    });

    expect(decision).toEqual({
      kind: "ACQUIRE_PRICING_DATA",
      targetWaypoint: "C",
      nextRouteIndex: 0,
    });
  });

  it("normalizes negative route index", () => {
    const decision = decideAcquirePricingDataStep({
      route: [
        { waypointSymbol: "A", hasMarket: true, hasShipyard: false },
        { waypointSymbol: "B", hasMarket: true, hasShipyard: false },
        { waypointSymbol: "C", hasMarket: true, hasShipyard: false },
      ],
      routeIndex: -1,
      shipWaypointSymbol: "C",
      shipNavStatus: "DOCKED",
    });

    expect(decision).toEqual({
      kind: "ACQUIRE_PRICING_DATA",
      targetWaypoint: "C",
      nextRouteIndex: 0,
    });
  });
});
