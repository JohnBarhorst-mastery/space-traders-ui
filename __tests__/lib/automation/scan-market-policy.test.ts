import { describe, expect, it } from "vitest";

import { MARKET_FRESHNESS_MS } from "@/lib/automation/fleet-config";
import { decideScanMarketStep } from "@/lib/automation/tasks/scan-market-policy";

function ageLookup(ages: Record<string, number>) {
  return (waypointSymbol: string) => ages[waypointSymbol] ?? Infinity;
}

describe("decideScanMarketStep", () => {
  it("sleeps when rotation is empty", () => {
    const decision = decideScanMarketStep({
      waypointRotation: [],
      rotationIndex: 0,
      shipWaypointSymbol: "X1-TEST-A1",
      shipNavStatus: "IN_ORBIT",
      getSnapshotAge: () => Infinity,
    });

    expect(decision).toEqual({ kind: "SLEEP", sleepMs: 0 });
  });

  it("sleeps until earliest stale time when all markets are fresh", () => {
    const decision = decideScanMarketStep({
      waypointRotation: ["A", "B", "C"],
      rotationIndex: 0,
      shipWaypointSymbol: "A",
      shipNavStatus: "DOCKED",
      getSnapshotAge: ageLookup({
        A: MARKET_FRESHNESS_MS - 5000,
        B: MARKET_FRESHNESS_MS - 2000,
        C: MARKET_FRESHNESS_MS - 9000,
      }),
    });

    expect(decision).toEqual({ kind: "SLEEP", sleepMs: 2000 });
  });

  it("travels to first stale waypoint in rotated order", () => {
    const decision = decideScanMarketStep({
      waypointRotation: ["A", "B", "C", "D"],
      rotationIndex: 1,
      shipWaypointSymbol: "A",
      shipNavStatus: "IN_ORBIT",
      getSnapshotAge: ageLookup({
        A: MARKET_FRESHNESS_MS - 1000,
        B: MARKET_FRESHNESS_MS - 1000,
        C: MARKET_FRESHNESS_MS,
        D: MARKET_FRESHNESS_MS - 1000,
      }),
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "C" });
  });

  it("docks when already at stale waypoint but not docked", () => {
    const decision = decideScanMarketStep({
      waypointRotation: ["A", "B"],
      rotationIndex: 0,
      shipWaypointSymbol: "A",
      shipNavStatus: "IN_ORBIT",
      getSnapshotAge: ageLookup({
        A: MARKET_FRESHNESS_MS,
        B: MARKET_FRESHNESS_MS - 1000,
      }),
    });

    expect(decision).toEqual({ kind: "DOCK", targetWaypoint: "A" });
  });

  it("scans and advances to the index after the scanned waypoint", () => {
    const decision = decideScanMarketStep({
      waypointRotation: ["A", "B", "C", "D"],
      rotationIndex: 0,
      shipWaypointSymbol: "C",
      shipNavStatus: "DOCKED",
      getSnapshotAge: ageLookup({
        A: MARKET_FRESHNESS_MS - 1000,
        B: MARKET_FRESHNESS_MS - 1000,
        C: MARKET_FRESHNESS_MS,
        D: MARKET_FRESHNESS_MS - 1000,
      }),
    });

    expect(decision).toEqual({
      kind: "SCAN",
      targetWaypoint: "C",
      nextRotationIndex: 3,
    });
  });

  it("wraps next rotation index at end of list", () => {
    const decision = decideScanMarketStep({
      waypointRotation: ["A", "B", "C"],
      rotationIndex: 2,
      shipWaypointSymbol: "C",
      shipNavStatus: "DOCKED",
      getSnapshotAge: ageLookup({
        A: MARKET_FRESHNESS_MS - 1000,
        B: MARKET_FRESHNESS_MS - 1000,
        C: MARKET_FRESHNESS_MS,
      }),
    });

    expect(decision).toEqual({
      kind: "SCAN",
      targetWaypoint: "C",
      nextRotationIndex: 0,
    });
  });
});
