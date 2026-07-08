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
   * Fuel fraction (0–1) below which a proactive top-up refuel is attempted at
   * every trade waypoint. Fires before buy/sell actions so the ship departs
   * fully fuelled.
   *
   * Percentage-based so the threshold scales correctly across all ship sizes:
   * a 400-capacity ship refuels when below 160 units (40%); a 100-capacity
   * ship refuels when below 40 units — keeping both well above the 20%
   * maintenance threshold that would preempt the trade task entirely.
   *
   * Default 0.4 = proactively refuel when below 40% fuel.
   * Must be higher than fuelLowThreshold (0.2) to be useful.
   */
  proactiveRefuelMinFuelPercent: number;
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
  proactiveRefuelMinFuelPercent: 0.4,
  conditionLowThreshold: 0.5,
  minerHandoffThreshold: 0.9,
};
