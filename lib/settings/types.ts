/**
 * Top-level AutomationSettings type.
 *
 * Composed of isolated section types, each owned by its own file under
 * sections/. To add a new settings category, create a new section file and
 * add it as a key here — nothing else in the settings infrastructure needs
 * to change.
 */

export type { FleetSettings } from "./sections/fleet";
export type { PurchaseSettings, PurchaseEntry } from "./sections/purchase";
export type { CreditSettings } from "./sections/credits";
export type { MaintenanceSettings } from "./sections/maintenance";
export type { TradingSettings } from "./sections/trading";

import type { FleetSettings } from "./sections/fleet";
import type { PurchaseSettings } from "./sections/purchase";
import type { CreditSettings } from "./sections/credits";
import type { MaintenanceSettings } from "./sections/maintenance";
import type { TradingSettings } from "./sections/trading";

export interface AutomationSettings {
  /**
   * Schema version. Increment when making breaking changes to the shape so
   * stored JSON can be migrated forward on read.
   */
  _version: number;
  /** Team strategy toggles, caps, and producer-per-team targets. */
  fleet: FleetSettings;
  /** Ship purchase queue and fleet phase transition thresholds. */
  purchase: PurchaseSettings;
  /** Credit reserve floors and contract acceptance multiplier. */
  credits: CreditSettings;
  /** Maintenance trigger thresholds (fuel, condition, miner handoff). */
  maintenance: MaintenanceSettings;
  /** Future trading system settings (no effect until trader tasks are built). */
  trading: TradingSettings;
}
