/**
 * Multi-system expansion settings.
 *
 * Controls when COMMAND departs to establish new systems and what it does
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
   * Maximum minutes to wait for probe market coverage before moving on.
   *
   * Probes take time to navigate to waypoints and scan markets. If coverage
   * takes longer than this timeout, COMMAND marks the system established and
   * returns home (trade routes will start thin and improve as probes check in).
   * Default: 20 minutes.
   */
  coverageTimeoutMinutes: number;
}

export const EXPANSION_DEFAULTS: ExpansionSettings = {
  enabled: false,
  probeCount: "all",
  coverageTimeoutMinutes: 20,
};
