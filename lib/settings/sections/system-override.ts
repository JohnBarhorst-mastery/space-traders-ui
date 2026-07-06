/**
 * Per-system settings overrides.
 *
 * The global AutomationSettings apply fleet-wide, but some decisions — ship
 * caps, probe saturation, purchase priority, trading enablement — need to be
 * independently tunable per system.
 *
 * `SystemOverrideSettings` is a partial overlay: only the fields you provide
 * override the global defaults. Absent fields fall through to the global value.
 *
 * Stored as `systemOverrides: Record<systemSymbol, SystemOverrideSettings>` in
 * the root AutomationSettings blob so the existing persistence layer handles
 * everything automatically.
 *
 * Usage (in orchestrator logic):
 *   const eff = getEffectiveSettings(ctx.settings, ship.nav.systemSymbol);
 *   eff.trading.maxTraderShips  // system-specific cap, or global default
 */

import type { AutomationSettings } from "../types";
import type { PurchaseEntry } from "./purchase";

// ─── Per-system override interface ───────────────────────────────────────────

export interface SystemOverrideSettings {
  /**
   * Cap on total automated ships in this system (purchase + trading + mining).
   * Prevents COMMAND from over-buying when establishing a secondary system.
   * null = no cap (uses global fleet sizing rules).
   * Default: null.
   */
  fleetCap: number | null;

  /**
   * Maximum number of TRADER ships in this system.
   * Overrides global trading.maxTraderShips for this system only.
   * null = inherit global.
   */
  maxTraderShips: number | null;

  /**
   * How many probes to station in this system.
   * "all"  = one probe per MARKETPLACE + SHIPYARD waypoint (recommended).
   * number = fixed count regardless of how many qualifying waypoints exist.
   * null   = inherit global behaviour (saturate all waypoints).
   * Default: null (inherit).
   */
  probeCount: number | "all" | null;

  /**
   * Override the purchase priority queue for ships bought in this system.
   * null = use global purchase.priority.
   * Useful for secondary systems that should focus only on trade ships and
   * probes rather than the miner-first ordering of the home system.
   * Default: null (inherit).
   */
  purchasePriority: PurchaseEntry[] | null;

  /**
   * Enable or disable trader teams in this system.
   * null = inherit global fleet.traderTeamsEnabled.
   * Default: null.
   */
  traderTeamsEnabled: boolean | null;

  /**
   * Enable or disable miner teams in this system.
   * null = inherit global fleet.minerTeamsEnabled.
   * Default: null.
   */
  minerTeamsEnabled: boolean | null;

  /**
   * Enable or disable circuit trade mode for this system specifically.
   * null = inherit global trading.circuitModeEnabled.
   * Default: null.
   */
  circuitModeEnabled: boolean | null;
}

// ─── Defaults ─────────────────────────────────────────────────────────────────

/**
 * Default per-system overrides — all null (inherit globals).
 * Applied when a system has no explicit override entry.
 */
export const SYSTEM_OVERRIDE_DEFAULTS: SystemOverrideSettings = {
  fleetCap: null,
  maxTraderShips: null,
  probeCount: null,
  purchasePriority: null,
  traderTeamsEnabled: null,
  minerTeamsEnabled: null,
  circuitModeEnabled: null,
};

// ─── Effective settings resolver ─────────────────────────────────────────────

/**
 * Resolve the effective `AutomationSettings` for a specific system.
 *
 * Starts from the global settings and applies any per-system overrides stored
 * under `settings.systemOverrides[systemSymbol]`. Fields with `null` values in
 * the override are treated as "inherit from global" and left unchanged.
 *
 * Returns a new `AutomationSettings` object — does not mutate the input.
 *
 * @example
 * const eff = getEffectiveSettings(ctx.settings, ship.nav.systemSymbol);
 * // eff.trading.maxTraderShips is the system-specific cap, or the global default
 * // eff.fleet.traderTeamsEnabled respects the per-system toggle if set
 */
export function getEffectiveSettings(
  settings: AutomationSettings,
  systemSymbol: string
): AutomationSettings {
  const overrides = settings.systemOverrides?.[systemSymbol];
  if (!overrides) return settings;

  return {
    ...settings,
    fleet: {
      ...settings.fleet,
      ...(overrides.traderTeamsEnabled !== null
        ? { traderTeamsEnabled: overrides.traderTeamsEnabled }
        : {}),
      ...(overrides.minerTeamsEnabled !== null
        ? { minerTeamsEnabled: overrides.minerTeamsEnabled }
        : {}),
    },
    purchase: {
      ...settings.purchase,
      ...(overrides.purchasePriority !== null
        ? { priority: overrides.purchasePriority }
        : {}),
    },
    trading: {
      ...settings.trading,
      ...(overrides.maxTraderShips !== null
        ? { maxTraderShips: overrides.maxTraderShips }
        : {}),
      ...(overrides.circuitModeEnabled !== null
        ? { circuitModeEnabled: overrides.circuitModeEnabled }
        : {}),
    },
  };
}

/**
 * Get the per-system fleet cap for a given system.
 *
 * Returns `null` if no cap is configured (no limit beyond global fleet rules).
 * Use this in purchase logic to prevent over-buying in secondary systems.
 */
export function getSystemFleetCap(
  settings: AutomationSettings,
  systemSymbol: string
): number | null {
  return settings.systemOverrides?.[systemSymbol]?.fleetCap ?? null;
}

/**
 * Get the effective probe count target for a system.
 *
 * Returns `"all"` (saturate every market/shipyard), a fixed number, or
 * the default `"all"` if no system-specific override is set.
 */
export function getSystemProbeTarget(
  settings: AutomationSettings,
  systemSymbol: string
): number | "all" {
  const override = settings.systemOverrides?.[systemSymbol]?.probeCount;
  if (override !== null && override !== undefined) return override;
  return "all"; // global default
}
