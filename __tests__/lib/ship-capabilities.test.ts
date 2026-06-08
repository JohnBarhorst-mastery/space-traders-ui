import { describe, it, expect } from "vitest";
import {
  canOrbit,
  canDock,
  canExtract,
  canSiphon,
  canSurvey,
  canRefuel,
  canRefuelFromCargo,
  canBuyOrSell,
  hasMiningLaser,
  hasGasSiphon,
  hasGasProcessor,
  hasSurveyor,
  hasOreRefinery,
  hasFuelRefinery,
  getCooldownRemaining,
} from "@/lib/ship-capabilities";
import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

// ─── Minimal fixtures ─────────────────────────────────────────────────────────

function makeShip(overrides: Partial<{
  status: "DOCKED" | "IN_ORBIT" | "IN_TRANSIT";
  mounts: { symbol: string }[];
  modules: { symbol: string }[];
  fuelCurrent: number;
  fuelCapacity: number;
  cargoItems: { symbol: string; units: number }[];
  frameCondition: number;
  cooldownSeconds: number;
}>): Ship {
  const o = overrides;
  return {
    symbol: "TEST-1",
    registration: { name: "TEST-1", factionSymbol: "COSMIC", role: "HAULER" },
    nav: {
      systemSymbol: "X1-TEST",
      waypointSymbol: "X1-TEST-A1",
      route: {
        origin: { symbol: "X1-TEST-A1", type: "PLANET", systemSymbol: "X1-TEST", x: 0, y: 0 },
        destination: { symbol: "X1-TEST-A1", type: "PLANET", systemSymbol: "X1-TEST", x: 0, y: 0 },
        departureTime: new Date().toISOString(),
        arrival: new Date().toISOString(),
      },
      status: o.status ?? "IN_ORBIT",
      flightMode: "CRUISE",
    },
    crew: { current: 0, required: 0, capacity: 0, rotation: "STRICT", morale: 0, wages: 0 },
    frame: { symbol: "FRAME_MINER", name: "Miner", description: "", condition: o.frameCondition ?? 1, integrity: 1, moduleSlots: 2, mountingPoints: 2, fuelCapacity: 100, requirements: { crew: 0 } },
    reactor: { symbol: "REACTOR_SOLAR_I", name: "Solar", description: "", condition: 1, integrity: 1, powerOutput: 10, requirements: { crew: 0 } },
    engine: { symbol: "ENGINE_ION_DRIVE_I", name: "Ion Drive", description: "", condition: 1, integrity: 1, speed: 30, requirements: { crew: 0 } },
    cooldown: { shipSymbol: "TEST-1", totalSeconds: 0, remainingSeconds: o.cooldownSeconds ?? 0, expiration: new Date().toISOString() },
    modules: (o.modules ?? []) as Ship["modules"],
    mounts: (o.mounts ?? []) as Ship["mounts"],
    cargo: {
      capacity: 40,
      units: (o.cargoItems ?? []).reduce((s, i) => s + i.units, 0),
      inventory: (o.cargoItems ?? []) as Ship["cargo"]["inventory"],
    },
    fuel: { current: o.fuelCurrent ?? 100, capacity: o.fuelCapacity ?? 100, consumed: { amount: 0, timestamp: new Date().toISOString() } },
  } as unknown as Ship;
}

function makeWaypoint(overrides: Partial<{
  type: Waypoint["type"];
  traits: { symbol: string }[];
}>): Waypoint {
  return {
    symbol: "X1-TEST-A1",
    type: overrides.type ?? "PLANET",
    systemSymbol: "X1-TEST",
    x: 0, y: 0,
    orbitals: [],
    traits: (overrides.traits ?? []) as Waypoint["traits"],
    modifiers: [],
    chart: { submittedBy: "AGENT", submittedOn: new Date().toISOString() },
    faction: { symbol: "COSMIC" },
    isUnderConstruction: false,
  } as unknown as Waypoint;
}

const miningLaser = { symbol: "MOUNT_MINING_LASER_I", name: "", description: "", strength: 10, requirements: { crew: 0, power: 0 } };
const gasSiphon = { symbol: "MOUNT_GAS_SIPHON_I", name: "", description: "", strength: 10, requirements: { crew: 0, power: 0 } };
const gasProcessor = { symbol: "MODULE_GAS_PROCESSOR_I", name: "", description: "", capacity: 10, requirements: { crew: 0, power: 0, slots: 1 } };
const oreRefinery = { symbol: "MODULE_ORE_REFINERY_I", name: "", description: "", capacity: 10, requirements: { crew: 0, power: 0, slots: 1 } };
const fuelRefinery = { symbol: "MODULE_FUEL_REFINERY_I", name: "", description: "", capacity: 10, requirements: { crew: 0, power: 0, slots: 1 } };
const surveyor = { symbol: "MOUNT_SURVEYOR_I", name: "", description: "", strength: 10, requirements: { crew: 0, power: 0 } };
const marketplaceWaypoint = makeWaypoint({ type: "PLANET", traits: [{ symbol: "MARKETPLACE" }] });
const asteroidWaypoint = makeWaypoint({ type: "ASTEROID" });
const gasGiantWaypoint = makeWaypoint({ type: "GAS_GIANT" });

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("canOrbit", () => {
  it("true when DOCKED", () => {
    expect(canOrbit(makeShip({ status: "DOCKED" }))).toBe(true);
  });
  it("false when IN_ORBIT", () => {
    expect(canOrbit(makeShip({ status: "IN_ORBIT" }))).toBe(false);
  });
  it("false when IN_TRANSIT", () => {
    expect(canOrbit(makeShip({ status: "IN_TRANSIT" }))).toBe(false);
  });
});

describe("canDock", () => {
  it("true when IN_ORBIT", () => {
    expect(canDock(makeShip({ status: "IN_ORBIT" }))).toBe(true);
  });
  it("false when DOCKED", () => {
    expect(canDock(makeShip({ status: "DOCKED" }))).toBe(false);
  });
});

describe("canExtract", () => {
  it("true when in orbit at asteroid with mining laser", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [miningLaser] });
    expect(canExtract(ship, asteroidWaypoint)).toBe(true);
  });
  it("false when docked", () => {
    const ship = makeShip({ status: "DOCKED", mounts: [miningLaser] });
    expect(canExtract(ship, asteroidWaypoint)).toBe(false);
  });
  it("false without mining laser", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [] });
    expect(canExtract(ship, asteroidWaypoint)).toBe(false);
  });
  it("false at non-extractable waypoint (planet)", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [miningLaser] });
    expect(canExtract(ship, makeWaypoint({ type: "PLANET" }))).toBe(false);
  });
  it("false at gas giant", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [miningLaser] });
    expect(canExtract(ship, gasGiantWaypoint)).toBe(false);
  });
});

describe("canSiphon", () => {
  it("true when in orbit at gas giant with siphon + processor", () => {
    const ship = makeShip({
      status: "IN_ORBIT",
      mounts: [gasSiphon],
      modules: [gasProcessor],
    });
    expect(canSiphon(ship, gasGiantWaypoint)).toBe(true);
  });
  it("false without gas processor module", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [gasSiphon], modules: [] });
    expect(canSiphon(ship, gasGiantWaypoint)).toBe(false);
  });
  it("false at non-gas-giant waypoint", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [gasSiphon], modules: [gasProcessor] });
    expect(canSiphon(ship, asteroidWaypoint)).toBe(false);
  });
});

describe("canSurvey", () => {
  it("true when in orbit at extractable waypoint with surveyor mount", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [surveyor] });
    expect(canSurvey(ship, asteroidWaypoint)).toBe(true);
  });
  it("false without surveyor mount", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [] });
    expect(canSurvey(ship, asteroidWaypoint)).toBe(false);
  });
  it("false at non-extractable waypoint", () => {
    const ship = makeShip({ status: "IN_ORBIT", mounts: [surveyor] });
    expect(canSurvey(ship, makeWaypoint({ type: "PLANET" }))).toBe(false);
  });
});

describe("canRefuel", () => {
  it("true when docked at marketplace with fuel below capacity", () => {
    const ship = makeShip({ status: "DOCKED", fuelCurrent: 50, fuelCapacity: 100 });
    expect(canRefuel(ship, marketplaceWaypoint)).toBe(true);
  });
  it("false when fuel is full", () => {
    const ship = makeShip({ status: "DOCKED", fuelCurrent: 100, fuelCapacity: 100 });
    expect(canRefuel(ship, marketplaceWaypoint)).toBe(false);
  });
  it("false when not docked", () => {
    const ship = makeShip({ status: "IN_ORBIT", fuelCurrent: 50, fuelCapacity: 100 });
    expect(canRefuel(ship, marketplaceWaypoint)).toBe(false);
  });
  it("false at waypoint without marketplace trait", () => {
    const ship = makeShip({ status: "DOCKED", fuelCurrent: 50, fuelCapacity: 100 });
    expect(canRefuel(ship, makeWaypoint({ type: "PLANET", traits: [] }))).toBe(false);
  });
});

describe("canRefuelFromCargo", () => {
  it("true when docked, fuel below capacity, FUEL in cargo", () => {
    const ship = makeShip({
      status: "DOCKED",
      fuelCurrent: 50,
      fuelCapacity: 100,
      cargoItems: [{ symbol: "FUEL", units: 5 }],
    });
    expect(canRefuelFromCargo(ship)).toBe(true);
  });
  it("false when no FUEL in cargo", () => {
    const ship = makeShip({
      status: "DOCKED",
      fuelCurrent: 50,
      fuelCapacity: 100,
      cargoItems: [],
    });
    expect(canRefuelFromCargo(ship)).toBe(false);
  });
  it("false when fuel is full even with FUEL in cargo", () => {
    const ship = makeShip({
      status: "DOCKED",
      fuelCurrent: 100,
      fuelCapacity: 100,
      cargoItems: [{ symbol: "FUEL", units: 5 }],
    });
    expect(canRefuelFromCargo(ship)).toBe(false);
  });
});

describe("canBuyOrSell", () => {
  it("true when docked at marketplace", () => {
    const ship = makeShip({ status: "DOCKED" });
    expect(canBuyOrSell(ship, marketplaceWaypoint)).toBe(true);
  });
  it("false when not docked", () => {
    const ship = makeShip({ status: "IN_ORBIT" });
    expect(canBuyOrSell(ship, marketplaceWaypoint)).toBe(false);
  });
});

describe("hasMiningLaser", () => {
  it("true when ship has mining laser mount", () => {
    expect(hasMiningLaser(makeShip({ mounts: [miningLaser] }))).toBe(true);
  });
  it("false when no mining laser mount", () => {
    expect(hasMiningLaser(makeShip({ mounts: [] }))).toBe(false);
  });
  it("false when only surveyor mount present", () => {
    expect(hasMiningLaser(makeShip({ mounts: [surveyor] }))).toBe(false);
  });
});

describe("hasGasSiphon", () => {
  it("true when ship has gas siphon mount", () => {
    expect(hasGasSiphon(makeShip({ mounts: [gasSiphon] }))).toBe(true);
  });
  it("false when no gas siphon mount", () => {
    expect(hasGasSiphon(makeShip({ mounts: [] }))).toBe(false);
  });
  it("false when only mining laser mount present", () => {
    expect(hasGasSiphon(makeShip({ mounts: [miningLaser] }))).toBe(false);
  });
});

describe("hasGasProcessor", () => {
  it("true when ship has gas processor module", () => {
    expect(hasGasProcessor(makeShip({ modules: [gasProcessor] }))).toBe(true);
  });
  it("false when no gas processor module", () => {
    expect(hasGasProcessor(makeShip({ modules: [] }))).toBe(false);
  });
});

describe("hasSurveyor", () => {
  it("true when ship has surveyor mount", () => {
    expect(hasSurveyor(makeShip({ mounts: [surveyor] }))).toBe(true);
  });
  it("false when no surveyor mount", () => {
    expect(hasSurveyor(makeShip({ mounts: [] }))).toBe(false);
  });
  it("false when only mining laser mount present", () => {
    expect(hasSurveyor(makeShip({ mounts: [miningLaser] }))).toBe(false);
  });
});

describe("hasOreRefinery", () => {
  it("true when ship has ore refinery module", () => {
    expect(hasOreRefinery(makeShip({ modules: [oreRefinery] }))).toBe(true);
  });
  it("false when no ore refinery module", () => {
    expect(hasOreRefinery(makeShip({ modules: [] }))).toBe(false);
  });
  it("false when only gas processor module present", () => {
    expect(hasOreRefinery(makeShip({ modules: [gasProcessor] }))).toBe(false);
  });
});

describe("hasFuelRefinery", () => {
  it("true when ship has fuel refinery module", () => {
    expect(hasFuelRefinery(makeShip({ modules: [fuelRefinery] }))).toBe(true);
  });
  it("false when no fuel refinery module", () => {
    expect(hasFuelRefinery(makeShip({ modules: [] }))).toBe(false);
  });
  it("false when only ore refinery module present", () => {
    expect(hasFuelRefinery(makeShip({ modules: [oreRefinery] }))).toBe(false);
  });
});

describe("getCooldownRemaining", () => {
  it("returns 0 when no cooldown", () => {
    expect(getCooldownRemaining(makeShip({ cooldownSeconds: 0 }))).toBe(0);
  });
  it("returns remaining seconds", () => {
    expect(getCooldownRemaining(makeShip({ cooldownSeconds: 42 }))).toBe(42);
  });
});
