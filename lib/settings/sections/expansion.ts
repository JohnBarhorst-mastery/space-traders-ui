/**
 * Multi-system expansion settings.
 *
 * Controls when COMMAND departs to establish new systems and what it buys
 * there. Expansion is opt-in — set `enabled: true` once the home system
 * has enough traders to sustain itself without COMMAND.
 */

export interface ExpansionSettings {
  /**
   * Master switch for the expansion mission.
   *
   * When true, the orchestrator monitors the expansion trigger condition.
   * When the trigger fires, COMMAND gets an ESTABLISH_SYSTEM task.
   * Default: false (opt-in — enable after home system is self-sustaining).
   */
  enabled: boolean;

  /**
   * Number of SHUTTLE-class traders that must be actively running TRADE tasks
   * in the home system before COMMAND is released to expand.
   *
   * SHUTTLEs are identified by FRAME_SHUTTLE. The trigger checks
   * `activeTraders >= shuttleThreshold` at the start of each orchestrator tick.
   * Default: 3 (matches the current purchase priority queue).
   */
  shuttleThreshold: number;

  /**
   * How many probes to purchase at the new system's shipyard.
   *
   * "all"  = one probe per MARKETPLACE + SHIPYARD waypoint discovered in the
   *          system (full sentinel coverage — recommended).
   * number = fixed count regardless of system size (use for small systems or
   *          when credits are tight).
   * Default: "all".
   */
  probeCount: number | "all";

  /**
   * Number of trade ships to purchase in each new system.
   * Default: 3.
   */
  tradeShipCount: number;

  /**
   * Ship type to purchase as traders in new systems.
   * Default: "SHIP_LIGHT_SHUTTLE" (cheap, already trader-eligible).
   */
  tradeShipType: string;

  /**
   * Maximum minutes to wait for probe market coverage before proceeding to
   * buy traders anyway.
   *
   * Probes take time to navigate to waypoints and scan markets. If coverage
   * takes longer than this timeout, COMMAND buys traders without full intel
   * (trade routes will start thin and improve as probes check in).
   * Default: 20 minutes.
   */
  coverageTimeoutMinutes: number;
}

export const EXPANSION_DEFAULTS: ExpansionSettings = {
  enabled: false,
  shuttleThreshold: 3,
  probeCount: "all",
  tradeShipCount: 3,
  tradeShipType: "SHIP_LIGHT_SHUTTLE",
  coverageTimeoutMinutes: 20,
};
