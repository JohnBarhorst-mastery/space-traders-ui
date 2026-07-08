/**
 * Top-level AutomationSettings type.
 *
 * Composed of isolated section types, each owned by its own file under
 * sections/. To add a new settings category, create a new section file and
 * add it as a key here — nothing else in the settings infrastructure needs
 * to change.
 */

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

import type { DaemonSettings } from "./sections/daemon";
import type { FleetSettings } from "./sections/fleet";
import type { PurchaseSettings } from "./sections/purchase";
import type { CreditSettings } from "./sections/credits";
import type { MaintenanceSettings } from "./sections/maintenance";
import type { TradingSettings } from "./sections/trading";
import type { SystemOverrideSettings } from "./sections/system-override";
import type { ExpansionSettings } from "./sections/expansion";
import type { ContractsSettings } from "./sections/contracts";
import type { RoutingSettings } from "./sections/routing";

export interface AutomationSettings {
  /**
   * Schema version. Increment when making breaking changes to the shape so
   * stored JSON can be migrated forward on read.
   */
  _version: number;
  /** Global daemon controls — master on/off switch for the automation loop. */
  daemon: DaemonSettings;
  /** Team strategy toggles, caps, and producer-per-team targets. */
  fleet: FleetSettings;
  /** Ship purchase queue and fleet phase transition thresholds. */
  purchase: PurchaseSettings;
  /** Credit reserve floors and contract acceptance multiplier. */
  credits: CreditSettings;
  /** Maintenance trigger thresholds (fuel, condition, miner handoff). */
  maintenance: MaintenanceSettings;
  /** Trading system settings. */
  trading: TradingSettings;
  /**
   * Per-system overrides. Keys are system symbols (e.g. "X1-AB12").
   * Each entry overrides specific global settings for that system only.
   * Fields set to null in an override inherit the corresponding global value.
   *
   * Used to configure secondary/expansion systems independently from the
   * home system (e.g. smaller trader caps, trade-only without mining).
   */
  systemOverrides: Record<string, SystemOverrideSettings>;
  /** Multi-system expansion mission settings. */
  expansion: ExpansionSettings;
  /**
   * Contract automation loop (negotiate → accept → buy-to-fulfill → deliver →
   * fulfill). Master `enabled` toggle is false by default; when off, only the
   * always-on Phase 1 fulfill sweep runs.
   */
  contracts: ContractsSettings;
  /**
   * Unified route planner settings (Dijkstra, DRIFT gating, fuel-source
   * trust levels). See `.opencode/plans/unified-route-planner.md`.
   */
  routing: RoutingSettings;
}
