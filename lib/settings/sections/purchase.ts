/**
 * Ship purchase priority settings.
 *
 * Controls the ordered list of ship types to acquire and the fleet-size
 * thresholds that govern phase transitions (BOOTSTRAP → GROWTH → MATURE).
 */

/**
 * A single entry in the purchase priority list.
 * Represents "buy `count` of `shipType`, then move to the next entry."
 */
export interface PurchaseEntry {
  /** Ship type string exactly as returned by the SpaceTraders API. */
  shipType: string;
  /** Number of this type to buy before advancing to the next entry. */
  count: number;
}

export interface PurchaseSettings {
  /**
   * Ordered purchase queue. The orchestrator works through this list in
   * sequence as credits allow. Each entry is expanded to `count` individual
   * purchases before the next entry is considered.
   *
   * Example: [{shipType:"SHIP_MINING_DRONE", count:3}, {shipType:"SHIP_LIGHT_HAULER", count:1}]
   * → buy 3 drones, then 1 hauler, then repeat from the last entry.
   */
  priority: PurchaseEntry[];
  /**
   * Number of dedicated producer ships (MINER or SIPHONER, excluding COMMAND)
   * required before leaving BOOTSTRAP phase.
   */
  haulerTransitionAt: number;
  /**
   * Total fleet size at which the orchestrator transitions from GROWTH to
   * MATURE phase.
   */
  maturePhaseAt: number;
}

export const PURCHASE_DEFAULTS: PurchaseSettings = {
  priority: [
    { shipType: "SHIP_MINING_DRONE", count: 3 },
    { shipType: "SHIP_LIGHT_SHUTTLE", count: 3 }, // cheap early traders — revenue before HAULER threshold
    { shipType: "SHIP_LIGHT_HAULER", count: 1 },
    { shipType: "SHIP_MINING_DRONE", count: 1 },
    { shipType: "SHIP_SURVEYOR", count: 1 },
    { shipType: "SHIP_SIPHON_DRONE", count: 1 },
  ],
  haulerTransitionAt: 5,
  maturePhaseAt: 12,
};

/**
 * Expand the `PurchaseEntry[]` priority list into a flat `string[]` array
 * compatible with the existing fleet-config `PURCHASE_PRIORITY` contract.
 *
 * Example: [{shipType:"SHIP_MINING_DRONE", count:3}] → ["SHIP_MINING_DRONE","SHIP_MINING_DRONE","SHIP_MINING_DRONE"]
 */
export function expandPurchasePriority(priority: PurchaseEntry[]): string[] {
  return priority.flatMap((entry) => Array(entry.count).fill(entry.shipType));
}
