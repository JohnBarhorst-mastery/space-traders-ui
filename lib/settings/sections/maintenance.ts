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
  conditionLowThreshold: 0.5,
  minerHandoffThreshold: 0.9,
};
