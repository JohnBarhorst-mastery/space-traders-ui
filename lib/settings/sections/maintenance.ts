/**
 * Ship maintenance threshold settings.
 *
 * Controls when ships are pulled from their current task to refuel or repair,
 * and at what cargo fill level miners signal haulers for pickup.
 */

export interface MaintenanceSettings {
  /**
   * Fuel fraction (0–1) below which a REFUEL task preempts the current task.
   * Default 0.2 = refuel when below 20% fuel.
   */
  fuelLowThreshold: number;
  /**
   * Minimum ship-fuel-unit deficit required before a proactive top-up refuel
   * is attempted at a trade waypoint. Because the market sells fuel in units
   * of 100 ship-fuel-units each, buying when the deficit is tiny wastes money
   * (e.g. paying 72 credits to add 5 fuel units to a nearly-full tank).
   *
   * Default 100 = only refuel if at least one full market unit's worth of
   * fuel is missing. Raise the value (e.g. 200) to refuel less frequently;
   * lower it toward 1 to approach the old "any shortfall triggers a refuel"
   * behaviour if you find routing suffers with the default.
   */
  proactiveRefuelMinDeficit: number;
  /**
   * Component condition (0–1) below which a REPAIR task is scheduled.
   * Default 0.5 = repair when any component drops below 50% condition.
   */
  conditionLowThreshold: number;
  /**
   * Cargo fill fraction (0–1) at which a miner signals its assigned hauler
   * for a pickup. Default 0.9 = signal when 90% full.
   */
  minerHandoffThreshold: number;
}

export const MAINTENANCE_DEFAULTS: MaintenanceSettings = {
  fuelLowThreshold: 0.2,
  proactiveRefuelMinDeficit: 100,
  conditionLowThreshold: 0.5,
  minerHandoffThreshold: 0.9,
};
