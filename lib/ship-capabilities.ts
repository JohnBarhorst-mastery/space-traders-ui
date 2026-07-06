import type { components } from "./api/types";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];
type WaypointTraitSymbol = components["schemas"]["WaypointTraitSymbol"];
type WaypointType = components["schemas"]["WaypointType"];

// ─── Extractable waypoint types ───────────────────────────────────────────────

/**
 * Waypoint types that support extract and survey operations.
 * Gas giants are excluded — they use siphon instead.
 */
const EXTRACTABLE_TYPES: WaypointType[] = [
  "ASTEROID",
  "ASTEROID_FIELD",
  "ENGINEERED_ASTEROID",
  "DEBRIS_FIELD",
];

// ─── Internal helpers ─────────────────────────────────────────────────────────

function hasTrait(waypoint: Waypoint, trait: WaypointTraitSymbol): boolean {
  return waypoint.traits.some((t) => t.symbol === trait);
}

function hasMount(ship: Ship, prefix: string): boolean {
  return ship.mounts.some((m) => m.symbol.startsWith(prefix));
}

function hasModule(ship: Ship, prefix: string): boolean {
  return ship.modules.some((m) => m.symbol.startsWith(prefix));
}

// ─── Nav / status ─────────────────────────────────────────────────────────────

/** Ship can enter orbit from DOCKED. Idempotent — safe if already in orbit. */
export function canOrbit(ship: Ship): boolean {
  return ship.nav.status === "DOCKED";
}

/** Ship can dock from IN_ORBIT. Idempotent — safe if already docked. */
export function canDock(ship: Ship): boolean {
  return ship.nav.status === "IN_ORBIT";
}

/** Ship can navigate to another waypoint in the same system. */
export function canNavigate(ship: Ship): boolean {
  return ship.nav.status === "IN_ORBIT";
}

/** Flight mode can be changed whenever the ship is not actively in transit. */
export function canChangeFlightMode(ship: Ship): boolean {
  return ship.nav.status !== "IN_TRANSIT";
}

// ─── Resource extraction ──────────────────────────────────────────────────────

/**
 * Ship can extract ore/minerals at this waypoint.
 * Requires: IN_ORBIT, extractable waypoint type, Mining Laser mount.
 */
export function canExtract(ship: Ship, waypoint: Waypoint): boolean {
  return (
    ship.nav.status === "IN_ORBIT" &&
    EXTRACTABLE_TYPES.includes(waypoint.type) &&
    hasMount(ship, "MOUNT_MINING_LASER")
  );
}

/**
 * Ship can siphon gases at this waypoint.
 * Requires: IN_ORBIT, GAS_GIANT waypoint type, Gas Siphon mount, Gas Processor module.
 */
export function canSiphon(ship: Ship, waypoint: Waypoint): boolean {
  return (
    ship.nav.status === "IN_ORBIT" &&
    waypoint.type === "GAS_GIANT" &&
    hasMount(ship, "MOUNT_GAS_SIPHON") &&
    hasModule(ship, "MODULE_GAS_PROCESSOR")
  );
}

/**
 * Ship can survey the current waypoint to create targeted extraction surveys.
 * Requires: IN_ORBIT, extractable waypoint type, Surveyor mount.
 */
export function canSurvey(ship: Ship, waypoint: Waypoint): boolean {
  return (
    ship.nav.status === "IN_ORBIT" &&
    EXTRACTABLE_TYPES.includes(waypoint.type) &&
    hasMount(ship, "MOUNT_SURVEYOR")
  );
}

// ─── Inter-system travel ──────────────────────────────────────────────────────

/**
 * Ship can use the jump gate at this waypoint.
 * Requires: IN_ORBIT, JUMP_GATE waypoint type.
 * Note: consumes one unit of antimatter from the local market.
 */
export function canJump(ship: Ship, waypoint: Waypoint): boolean {
  return ship.nav.status === "IN_ORBIT" && waypoint.type === "JUMP_GATE";
}

/**
 * Ship can warp to a destination in another system.
 * Requires: IN_ORBIT, Warp Drive module installed.
 */
export function canWarp(ship: Ship): boolean {
  return (
    ship.nav.status === "IN_ORBIT" && hasModule(ship, "MODULE_WARP_DRIVE")
  );
}

// ─── Scanning ─────────────────────────────────────────────────────────────────

/**
 * Ship can scan nearby systems, waypoints, or ships.
 * Requires: IN_ORBIT, Sensor Array mount.
 * Places ship on cooldown after use.
 */
export function canScan(ship: Ship): boolean {
  return (
    ship.nav.status === "IN_ORBIT" && hasMount(ship, "MOUNT_SENSOR_ARRAY")
  );
}

// ─── Shipyard actions (all require DOCKED at SHIPYARD) ───────────────────────

/** Ship can be repaired at this waypoint. One or more components must be damaged. */
export function canRepair(ship: Ship, waypoint: Waypoint): boolean {
  return (
    ship.nav.status === "DOCKED" &&
    hasTrait(waypoint, "SHIPYARD") &&
    (ship.frame.condition < 1 ||
      ship.reactor.condition < 1 ||
      ship.engine.condition < 1)
  );
}

/** Ship can access the shipyard (purchase ships, scrap, install/remove mounts). */
export function canUseShipyard(ship: Ship, waypoint: Waypoint): boolean {
  return ship.nav.status === "DOCKED" && hasTrait(waypoint, "SHIPYARD");
}

// ─── Marketplace actions (all require DOCKED at MARKETPLACE) ─────────────────

/**
 * Ship can refuel from the local market.
 * Requires: DOCKED, MARKETPLACE trait, fuel below capacity.
 * Note: market must be selling FUEL — this is a best-effort check based on
 * trait alone. The full check (market.tradeGoods includes FUEL) requires a
 * market fetch that isn't always available.
 */
export function canRefuel(ship: Ship, waypoint: Waypoint): boolean {
  return (
    ship.nav.status === "DOCKED" &&
    hasTrait(waypoint, "MARKETPLACE") &&
    ship.fuel.current < ship.fuel.capacity
  );
}

/**
 * Ship can refuel from FUEL items in its own cargo hold.
 * Requires: DOCKED, at least 1 unit of FUEL in cargo, fuel below capacity.
 * No MARKETPLACE trait required — works anywhere the ship can dock.
 */
export function canRefuelFromCargo(ship: Ship): boolean {
  return (
    ship.nav.status === "DOCKED" &&
    ship.fuel.current < ship.fuel.capacity &&
    ship.cargo.inventory.some((item) => item.symbol === "FUEL")
  );
}

/** Ship can buy or sell cargo at this waypoint. */
export function canBuyOrSell(ship: Ship, waypoint: Waypoint): boolean {
  return ship.nav.status === "DOCKED" && hasTrait(waypoint, "MARKETPLACE");
}

// ─── Mining laser ─────────────────────────────────────────────────────────────

/**
 * Ship has a mining laser mount installed.
 *
 * Used to gate the auto-extract UI independently of nav status or waypoint type.
 * A ship with a mining laser can start a job from anywhere — the loop will
 * navigate to the nearest extractable waypoint on its own.
 */
export function hasMiningLaser(ship: Ship): boolean {
  return hasMount(ship, "MOUNT_MINING_LASER");
}

/**
 * Ship has a gas siphon mount installed (MOUNT_GAS_SIPHON_*).
 * Used by the orchestrator to assign SIPHON tasks.
 */
export function hasGasSiphon(ship: Ship): boolean {
  return hasMount(ship, "MOUNT_GAS_SIPHON");
}

/**
 * Ship has a gas processor module installed (MODULE_GAS_PROCESSOR_*).
 * Required alongside a gas siphon mount to perform siphon operations.
 */
export function hasGasProcessor(ship: Ship): boolean {
  return hasModule(ship, "MODULE_GAS_PROCESSOR");
}

/**
 * Ship has a surveyor mount installed (MOUNT_SURVEYOR_*).
 * Used by the orchestrator to assign SURVEY tasks.
 */
export function hasSurveyor(ship: Ship): boolean {
  return hasMount(ship, "MOUNT_SURVEYOR");
}

/**
 * Ship has an ore refinery module installed (MODULE_ORE_REFINERY_*).
 * Used to gate refine-before-sell logic in automation.
 */
export function hasOreRefinery(ship: Ship): boolean {
  return hasModule(ship, "MODULE_ORE_REFINERY");
}

/**
 * Ship has a fuel refinery module installed (MODULE_FUEL_REFINERY_*).
 * Used to gate refine-before-sell logic for hydrocarbon cargo.
 */
export function hasFuelRefinery(ship: Ship): boolean {
  return hasModule(ship, "MODULE_FUEL_REFINERY");
}

// ─── Cooldown ─────────────────────────────────────────────────────────────────

/**
 * Returns remaining cooldown seconds from the ship's current state.
 * Returns 0 when no cooldown is active.
 *
 * Actions gated by cooldown: extract, siphon, survey, scan, warp jump.
 */
export function getCooldownRemaining(ship: Ship): number {
  return ship.cooldown.remainingSeconds ?? 0;
}

// ─── Trading ──────────────────────────────────────────────────────────────────

/**
 * Ship is eligible to be assigned TRADE tasks.
 *
 * Requirements:
 *   - No mining laser mounts (dedicated extraction ships are not traders)
 *   - No gas siphon mounts (siphoners are not traders)
 *   - Cargo capacity ≥ 40 units (minimum useful trade lot size)
 *   - Fuel capacity ≥ 120 units (enough for round trips between nearby markets)
 *
 * @param ignoreWeaponry - When true, skip the mining-laser and gas-siphon
 *   checks. Used for the COMMAND ship, which may carry a mining laser from
 *   early game but should still be assigned TRADE tasks as its fallback.
 */
export function isTraderEligible(
  ship: Ship,
  { ignoreWeaponry = false }: { ignoreWeaponry?: boolean } = {}
): boolean {
  if (!ignoreWeaponry) {
    if (hasMount(ship, "MOUNT_MINING_LASER")) return false;
    if (hasMount(ship, "MOUNT_GAS_SIPHON")) return false;
  }
  if (ship.cargo.capacity < 40) return false;
  if (ship.fuel.capacity > 0 && ship.fuel.capacity < 120) return false;
  return true;
}

/**
 * Ship is a SHIP_PROBE (Frame Probe with no fuel capacity).
 *
 * Probes are solar-powered and can navigate despite having zero fuel capacity.
 * They are used as permanent market sentinel stations.
 */
export function isProbe(ship: Ship): boolean {
  return ship.frame.symbol === "FRAME_PROBE";
}
