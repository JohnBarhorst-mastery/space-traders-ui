import { describe, it, expect } from "vitest";
import {
  calcDistance,
  calcFuelCost,
  calcTravelTime,
  formatDuration,
} from "@/lib/nav-estimates";

describe("calcDistance", () => {
  it("returns 0 for same point", () => {
    expect(calcDistance(0, 0, 0, 0)).toBe(0);
  });

  it("calculates axis-aligned distance", () => {
    expect(calcDistance(0, 0, 3, 4)).toBe(5);
  });

  it("is symmetric", () => {
    const ab = calcDistance(1, 2, 7, 10);
    const ba = calcDistance(7, 10, 1, 2);
    expect(ab).toBeCloseTo(ba);
  });
});

describe("calcFuelCost", () => {
  it("DRIFT always costs 1", () => {
    expect(calcFuelCost(0, "DRIFT")).toBe(1);
    expect(calcFuelCost(500, "DRIFT")).toBe(1);
  });

  it("BURN doubles the distance cost (min 2)", () => {
    expect(calcFuelCost(0, "BURN")).toBe(2);
    expect(calcFuelCost(5, "BURN")).toBe(10);
    expect(calcFuelCost(100, "BURN")).toBe(200);
  });

  it("CRUISE and STEALTH cost max(1, dist)", () => {
    expect(calcFuelCost(0, "CRUISE")).toBe(1);
    expect(calcFuelCost(50, "CRUISE")).toBe(50);
    expect(calcFuelCost(0, "STEALTH")).toBe(1);
    expect(calcFuelCost(75, "STEALTH")).toBe(75);
  });
});

describe("calcTravelTime", () => {
  it("adds 15-second base overhead", () => {
    // dist=0 → max(1,0)=1 → round(1 * (25/10) + 15) = round(2.5+15) = round(17.5) = 18
    const t = calcTravelTime(0, "CRUISE", 10);
    expect(t).toBeGreaterThanOrEqual(15);
  });

  it("BURN is faster than CRUISE for same distance", () => {
    const burn = calcTravelTime(100, "BURN", 30);
    const cruise = calcTravelTime(100, "CRUISE", 30);
    expect(burn).toBeLessThan(cruise);
  });

  it("DRIFT is much slower than CRUISE", () => {
    const drift = calcTravelTime(100, "DRIFT", 30);
    const cruise = calcTravelTime(100, "CRUISE", 30);
    expect(drift).toBeGreaterThan(cruise);
  });

  it("higher engine speed means shorter travel time", () => {
    const slow = calcTravelTime(100, "CRUISE", 10);
    const fast = calcTravelTime(100, "CRUISE", 30);
    expect(fast).toBeLessThan(slow);
  });
});

describe("formatDuration", () => {
  it("shows seconds for sub-minute durations", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(0)).toBe("0s");
  });

  it("shows minutes and seconds for 60+ seconds", () => {
    expect(formatDuration(60)).toMatch(/1m/);
    expect(formatDuration(90)).toMatch(/1m/);
    expect(formatDuration(90)).toMatch(/30s/);
  });

  it("shows only minutes when seconds is 0", () => {
    expect(formatDuration(120)).toBe("2m");
  });
});
