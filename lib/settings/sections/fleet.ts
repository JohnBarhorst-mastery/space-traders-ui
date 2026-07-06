/**
 * Fleet strategy settings.
 *
 * Controls which operation modes are active and their caps.
 */

export interface FleetSettings {
  /**
   * Master switch for TRADER ships.
   *
   * When true (default), the system deploys probe sentinels to all market and
   * shipyard waypoints and assigns TRADE tasks to eligible ships. The COMMAND
   * ship trades as its fallback between ship purchases and expansion missions.
   *
   * Disable to pause all trade activity.
   */
  traderTeamsEnabled: boolean;
}

export const FLEET_DEFAULTS: FleetSettings = {
  traderTeamsEnabled: true,
};
