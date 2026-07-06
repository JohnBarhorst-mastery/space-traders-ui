/**
 * Daemon settings section.
 *
 * Controls global automation behavior. The `automationEnabled` flag is checked
 * once per tick in the automation loop — setting it to false is equivalent to
 * pausing all automation persistently across server restarts.
 */

export interface DaemonSettings {
  /**
   * Master switch for the automation loop.
   * When false, the loop keeps running but skips every orchestrator tick.
   * Defaults to true so automation starts immediately on server boot.
   */
  automationEnabled: boolean;
}

export const DAEMON_DEFAULTS: DaemonSettings = {
  automationEnabled: true,
};
