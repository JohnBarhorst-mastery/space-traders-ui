/**
 * Automation settings — persistence layer.
 *
 * Settings are stored as a single JSON blob in the `app_meta` SQLite table
 * under the key "automation_settings". Reads merge stored values with typed
 * section defaults so new fields added in future versions are always populated.
 *
 * Usage:
 *   import { getSettings, updateSettings } from "@/lib/settings";
 *   const settings = getSettings();   // synchronous — SQLite is sync
 *   updateSettings({ credits: { shipPurchaseCreditFloor: 150_000 } });
 */

import "server-only";

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { appMeta } from "@/lib/db/schema";

import type { AutomationSettings } from "./types";
import { DAEMON_DEFAULTS } from "./sections/daemon";
import { FLEET_DEFAULTS } from "./sections/fleet";
import { PURCHASE_DEFAULTS } from "./sections/purchase";
import { CREDIT_DEFAULTS } from "./sections/credits";
import { MAINTENANCE_DEFAULTS } from "./sections/maintenance";
import { TRADING_DEFAULTS } from "./sections/trading";
import { EXPANSION_DEFAULTS } from "./sections/expansion";
import { CONTRACTS_DEFAULTS } from "./sections/contracts";
import { ROUTING_DEFAULTS } from "./sections/routing";

export type { AutomationSettings } from "./types";
export type { DaemonSettings } from "./sections/daemon";
export type { FleetSettings } from "./sections/fleet";
export type { PurchaseSettings, PurchaseEntry } from "./sections/purchase";
export type { CreditSettings } from "./sections/credits";
export type { MaintenanceSettings } from "./sections/maintenance";
export type { TradingSettings } from "./sections/trading";
export type { SystemOverrideSettings } from "./sections/system-override";
export type { ExpansionSettings } from "./sections/expansion";
export type { ContractsSettings } from "./sections/contracts";
export type { RoutingSettings } from "./sections/routing";
export {
  expandPurchasePriority,
} from "./sections/purchase";
export {
  getEffectiveSettings,
  getSystemFleetCap,
  getSystemProbeTarget,
} from "./sections/system-override";

// ─── Constants ────────────────────────────────────────────────────────────────

const SETTINGS_KEY = "automation_settings";

/**
 * Current schema version. Bump this when making breaking changes and add a
 * migration case to `migrateSettings`.
 */
const CURRENT_VERSION = 1;

// ─── Defaults ─────────────────────────────────────────────────────────────────

export const DEFAULT_SETTINGS: AutomationSettings = {
  _version: CURRENT_VERSION,
  daemon: DAEMON_DEFAULTS,
  fleet: FLEET_DEFAULTS,
  purchase: PURCHASE_DEFAULTS,
  credits: CREDIT_DEFAULTS,
  maintenance: MAINTENANCE_DEFAULTS,
  trading: TRADING_DEFAULTS,
  systemOverrides: {},
  expansion: EXPANSION_DEFAULTS,
  contracts: CONTRACTS_DEFAULTS,
  routing: ROUTING_DEFAULTS,
};

// ─── Deep partial type ────────────────────────────────────────────────────────

export type DeepPartial<T> = T extends object
  ? { [P in keyof T]?: DeepPartial<T[P]> }
  : T;

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Deep-merge `overrides` onto `base`. Plain objects are merged recursively;
 * all other values (arrays, primitives, null) are replaced by the override.
 */
function deepMerge(
  base: Record<string, unknown>,
  overrides: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const key of Object.keys(overrides)) {
    const overrideVal = overrides[key];
    if (overrideVal === undefined) continue;

    const baseVal = base[key];
    if (
      overrideVal !== null &&
      typeof overrideVal === "object" &&
      !Array.isArray(overrideVal) &&
      baseVal !== null &&
      typeof baseVal === "object" &&
      !Array.isArray(baseVal)
    ) {
      result[key] = deepMerge(
        baseVal as Record<string, unknown>,
        overrideVal as Record<string, unknown>
      );
    } else {
      result[key] = overrideVal;
    }
  }
  return result;
}

/**
 * Merge stored JSON onto section defaults so that any field absent from stored
 * data (e.g. a newly added field) falls back to the default value.
 */
function mergeWithDefaults(stored: Partial<AutomationSettings>): AutomationSettings {
  return {
    _version: CURRENT_VERSION,
    daemon: { ...DAEMON_DEFAULTS, ...(stored.daemon ?? {}) },
    fleet: { ...FLEET_DEFAULTS, ...(stored.fleet ?? {}) },
    purchase: { ...PURCHASE_DEFAULTS, ...(stored.purchase ?? {}) },
    credits: { ...CREDIT_DEFAULTS, ...(stored.credits ?? {}) },
    maintenance: { ...MAINTENANCE_DEFAULTS, ...(stored.maintenance ?? {}) },
    trading: { ...TRADING_DEFAULTS, ...(stored.trading ?? {}) },
    expansion: { ...EXPANSION_DEFAULTS, ...(stored.expansion ?? {}) },
    contracts: { ...CONTRACTS_DEFAULTS, ...(stored.contracts ?? {}) },
    routing: { ...ROUTING_DEFAULTS, ...(stored.routing ?? {}) },
    // Per-system overrides are plain objects — spread stored entries onto an empty
    // base so new systems picked up in future resets appear with null overrides.
    systemOverrides: { ...(stored.systemOverrides ?? {}) },
  };
}

/**
 * Run forward migrations when the stored `_version` is older than
 * `CURRENT_VERSION`. Add cases here as the schema evolves.
 */
function migrateSettings(stored: Partial<AutomationSettings>): Partial<AutomationSettings> {
  const version = stored._version ?? 0;
  if (version >= CURRENT_VERSION) return stored;

  // Future migration example:
  // if (version < 2) { stored = { ...stored, newSection: NEW_DEFAULTS }; }

  return stored;
}

function readRaw(): string | null {
  return (
    db.select().from(appMeta).where(eq(appMeta.key, SETTINGS_KEY)).get()
      ?.value ?? null
  );
}

function writeRaw(value: string): void {
  db.insert(appMeta)
    .values({ key: SETTINGS_KEY, value })
    .onConflictDoUpdate({ target: appMeta.key, set: { value } })
    .run();
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Read the current automation settings.
 *
 * Synchronous — uses the better-sqlite3 synchronous driver.
 * Falls back to `DEFAULT_SETTINGS` if nothing is stored or parsing fails.
 */
export function getSettings(): AutomationSettings {
  const raw = readRaw();
  if (!raw) return DEFAULT_SETTINGS;

  try {
    const parsed = JSON.parse(raw) as Partial<AutomationSettings>;
    const migrated = migrateSettings(parsed);
    return mergeWithDefaults(migrated);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/**
 * Deep-merge `partial` onto the current settings and persist the result.
 *
 * Only the provided keys are changed — unspecified sections remain at their
 * current (or default) values. Returns the merged settings.
 *
 * Synchronous — uses the better-sqlite3 synchronous driver.
 */
export function updateSettings(
  partial: DeepPartial<AutomationSettings>
): AutomationSettings {
  const current = getSettings();
  const merged = deepMerge(
    current as unknown as Record<string, unknown>,
    partial as Record<string, unknown>
  ) as unknown as AutomationSettings;
  writeRaw(JSON.stringify(merged));
  return merged;
}

/**
 * Reset all settings to factory defaults. Returns the defaults.
 */
export function resetSettings(): AutomationSettings {
  writeRaw(JSON.stringify(DEFAULT_SETTINGS));
  return DEFAULT_SETTINGS;
}
