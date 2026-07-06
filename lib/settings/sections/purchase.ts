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
   * In trade mode (traderTeamsEnabled, no miners), this list is overridden
   * by the dynamic trade-mode priority: probes first, then shuttles up to
   * haulerTransitionAt, then haulers indefinitely.
   *
   * Example: [{shipType:"SHIP_LIGHT_SHUTTLE", count:3}, {shipType:"SHIP_LIGHT_HAULER", count:1}]
   */
  priority: PurchaseEntry[];
  /**
   * Number of SHUTTLE-class traders (FRAME_SHUTTLE, role TRADER) required before
   * the orchestrator leaves BOOTSTRAP phase and begins buying haulers.
   *
   * This is also the expansion trigger threshold — COMMAND will not depart on
   * an ESTABLISH_SYSTEM mission until this many shuttles are actively trading.
   *
   * Default: 3.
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
    { shipType: "SHIP_LIGHT_SHUTTLE", count: 3 },
    { shipType: "SHIP_LIGHT_HAULER", count: 1 },
  ],
  haulerTransitionAt: 3,
  maturePhaseAt: 12,
};

/**
 * Expand the `PurchaseEntry[]` priority list into a flat `string[]` array
 * compatible with the existing fleet-config `PURCHASE_PRIORITY` contract.
 *
 * Example: [{shipType:"SHIP_LIGHT_SHUTTLE", count:3}] → ["SHIP_LIGHT_SHUTTLE","SHIP_LIGHT_SHUTTLE","SHIP_LIGHT_SHUTTLE"]
 */
export function expandPurchasePriority(priority: PurchaseEntry[]): string[] {
  return priority.flatMap((entry) => Array(entry.count).fill(entry.shipType));
}
