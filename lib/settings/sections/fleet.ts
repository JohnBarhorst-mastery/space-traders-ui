/**
 * Fleet strategy settings.
 *
 * Controls which team types are active, their caps, and how many producers
 * belong to each team before a new team is started.
 */

export interface FleetSettings {
  /** Master switch for MINER teams. When false, no miner teams are created or filled. */
  minerTeamsEnabled: boolean;
  /** Master switch for SIPHON teams. When false, no siphon teams are created or filled. */
  siphonTeamsEnabled: boolean;
  /**
   * Master switch for TRADER ships.
   *
   * When true (default), the system deploys probe sentinels to all market and
   * shipyard waypoints and assigns TRADE tasks to eligible ships. The COMMAND
   * ship trades as its fallback between ship purchases.
   *
   * Disable to pause all trade activity without affecting other fleet roles.
   */
  traderTeamsEnabled: boolean;
  /**
   * Hard cap on MINER teams. null means the geographic limit (number of viable
   * asteroid-field + market pairs) acts as the cap instead.
   */
  maxMinerTeams: number | null;
  /**
   * Hard cap on SIPHON teams during early phases. null means no settings-level
   * cap (geographic limit applies). Set to 0 to disable siphon expansion.
   */
  maxSiphonTeamsEarlyPhase: number;
  /**
   * Hard cap on SIPHON teams overall. null means geographic limit applies.
   */
  maxSiphonTeams: number | null;
  /**
   * Reserved: maximum TRADER teams (not yet consumed by automation).
   */
  maxTraderTeams: number;
  /**
   * Target number of producers (miners or siphoners) per team before a new
   * team is created. Applies to both MINER and SIPHON teams.
   */
  producersPerTeamTarget: number;
}

export const FLEET_DEFAULTS: FleetSettings = {
  minerTeamsEnabled: false,
  siphonTeamsEnabled: false,
  traderTeamsEnabled: true,
  maxMinerTeams: null,
  maxSiphonTeamsEarlyPhase: 0,
  maxSiphonTeams: null,
  maxTraderTeams: 0,
  producersPerTeamTarget: 5,
};
