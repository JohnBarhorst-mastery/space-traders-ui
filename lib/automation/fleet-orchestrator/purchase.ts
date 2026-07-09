import type { TickContext, ShipRole } from "@/lib/automation/types";
import {
  SHIP_PURCHASE_CREDIT_FLOOR,
  PURCHASE_PRIORITY as DEFAULT_PURCHASE_PRIORITY,
} from "@/lib/automation/fleet-config";
import { createAutomationLogger } from "@/lib/automation/logger";
import { expandPurchasePriority, getEffectiveSettings } from "@/lib/settings";
import { getNearestShipyard } from "@/lib/automation/market-intelligence";
import {
  assignFleetTask,
  assignTaskToShip,
  createFleetTask,
  failFleetTask,
  getFleetTask,
  getShipRoleRow,
  isShipTaskInBackoff,
} from "@/lib/db/fleet";
import {
  getCoveredWaypointCountInSystem,
  getAssignedProbeSymbolsInSystem,
} from "@/lib/db/probe-assignments";
import { getLatestShipyardPricingSnapshotsForWaypoints } from "@/lib/db/shipyard";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { isProbe, isTraderEligible } from "@/lib/ship-capabilities";

import { buildPurchaseFailureKey } from "@/lib/automation/fleet-orchestrator/helpers";
import type {
  GamePhase,
  Ship,
  Waypoint,
} from "@/lib/automation/fleet-orchestrator/types";
import type {
  AcquirePricingDataTaskMeta,
  PricingDataRouteTarget,
  PurchaseTaskMeta,
} from "@/lib/automation/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

interface TryPurchaseNextShipParams {
  ctx: TickContext;
  ships: Ship[];
  automatedSymbols: Set<string>;
  commandShip: Ship | null;
  phase: GamePhase;
  getRoleForAssignment: (shipSymbol: string, fallbackRole: ShipRole) => ShipRole;
}

interface PurchasePriceResolution {
  shipType: string;
  purchasePrice: number;
}

interface PurchaseTargetResolution extends PurchasePriceResolution {
  targetShipyard: string;
}

function buildMissingShipyardIntelRoute(
  waypoints: Waypoint[],
  missingShipyardSymbols: Set<string>
): PricingDataRouteTarget[] {
  return waypoints
    .filter((wp) => missingShipyardSymbols.has(wp.symbol))
    .sort((a, b) => a.symbol.localeCompare(b.symbol))
    .map((wp) => ({
      waypointSymbol: wp.symbol,
      hasMarket: wp.traits.some((t) => t.symbol === "MARKETPLACE"),
      hasShipyard: true,
    }));
}

function buildShipyardIntelRoute(waypoints: Waypoint[]): PricingDataRouteTarget[] {
  return buildMissingShipyardIntelRoute(
    waypoints,
    new Set(waypoints.map((wp) => wp.symbol))
  );
}

function shouldAssignCommandShipyardIntel(
  missingShipyardSymbols: Set<string>
): boolean {
  return missingShipyardSymbols.size > 0;
}

function isPreemptableCommandTaskType(taskType: string): boolean {
  return (
    taskType === "HAUL" ||
    taskType === "TRADE" ||
    taskType === "ACQUIRE_PRICING_DATA" ||
    taskType === "SCAN_MARKET"
  );
}

function preemptCommandTask(params: {
  taskId: number;
  shipSymbol: string;
  taskType: string;
}): void {
  const { taskId, shipSymbol, taskType } = params;
  failFleetTask(taskId);
  orchestratorLogger.info("Preempted COMMAND task for fleet expansion", {
    shipSymbol,
    taskId,
    taskType,
  });
}

function isShipyardOnlyIntelRoute(route: PricingDataRouteTarget[]): boolean {
  return route.length > 0 && route.every((target) => target.hasShipyard);
}

function isCommandShipyardIntelTask(task: ReturnType<typeof getFleetTask> | null): boolean {
  if (!task || task.type !== "ACQUIRE_PRICING_DATA") return false;

  try {
    const meta = JSON.parse(task.metadata) as AcquirePricingDataTaskMeta;
    if (!Array.isArray(meta.route) || meta.singlePass === true) return false;
    return isShipyardOnlyIntelRoute(meta.route);
  } catch {
    return false;
  }
}

function resolveFallbackShipType(
  automatedShipCount: number,
  purchasePriority: string[] = DEFAULT_PURCHASE_PRIORITY
): string {
  const indexed = purchasePriority[automatedShipCount - 1];
  if (indexed) return indexed;

  return (
    purchasePriority[purchasePriority.length - 1] ?? "SHIP_MINING_DRONE"
  );
}

function resolvePurchaseTargetWithPrice(params: {
  preferredShipTypes: string[];
  liveListings?: ReadonlyArray<{ type: string; purchasePrice: number }>;
  getLastKnownPrice: (shipType: string) => number | null;
}): PurchasePriceResolution | null {
  const { preferredShipTypes, liveListings, getLastKnownPrice } = params;
  if (preferredShipTypes.length === 0) return null;

  if (Array.isArray(liveListings) && liveListings.length > 0) {
    const listingByShipType = new Map<string, { purchasePrice: number }>(
      liveListings.map((listing) => [String(listing.type), listing])
    );

    for (const shipType of preferredShipTypes) {
      const listing = listingByShipType.get(shipType);
      if (!listing) continue;
      return {
        shipType,
        purchasePrice: listing.purchasePrice,
      };
    }

    return null;
  }

  const goalShipType = preferredShipTypes[0];
  const knownPrice = getLastKnownPrice(goalShipType);
  if (knownPrice == null) return null;

  return {
    shipType: goalShipType,
    purchasePrice: knownPrice,
  };
}

function resolvePurchaseTargetFromKnownShipyards(params: {
  preferredShipTypes: string[];
  shipyardWaypoints: Waypoint[];
  listingsByWaypoint: Map<
    string,
    ReadonlyArray<{ type: string; purchasePrice: number }>
  >;
  shipX: number;
  shipY: number;
}): PurchaseTargetResolution | null {
  const {
    preferredShipTypes,
    shipyardWaypoints,
    listingsByWaypoint,
    shipX,
    shipY,
  } = params;

  for (const shipType of preferredShipTypes) {
    const candidates = shipyardWaypoints
      .map((waypoint) => {
        const listings = listingsByWaypoint.get(waypoint.symbol) ?? [];
        const listing = listings.find((item) => item.type === shipType);
        if (!listing) return null;

        const purchasePrice = Number(listing.purchasePrice);
        if (!Number.isFinite(purchasePrice) || purchasePrice <= 0) return null;

        return {
          waypoint,
          purchasePrice,
        };
      })
      .filter((candidate): candidate is { waypoint: Waypoint; purchasePrice: number } =>
        candidate !== null
      );

    if (candidates.length === 0) continue;

    const nearest = getNearestShipyard(
      candidates.map((candidate) => candidate.waypoint),
      shipX,
      shipY
    );
    if (!nearest) continue;

    const selected = candidates.find(
      (candidate) => candidate.waypoint.symbol === nearest.symbol
    );
    if (!selected) continue;

    return {
      shipType,
      purchasePrice: selected.purchasePrice,
      targetShipyard: nearest.symbol,
    };
  }

  return null;
}

function assignCommandShipyardIntelTask(params: {
  commandShip: Ship;
  currentTask: ReturnType<typeof getFleetTask> | null;
  route: PricingDataRouteTarget[];
  fallbackRole: ShipRole;
  getRoleForAssignment: (shipSymbol: string, fallbackRole: ShipRole) => ShipRole;
}): void {
  const { commandShip, currentTask, route, fallbackRole, getRoleForAssignment } =
    params;
  if (route.length === 0) return;
  if (isCommandShipyardIntelTask(currentTask)) return;

  if (currentTask && isPreemptableCommandTaskType(currentTask.type)) {
    preemptCommandTask({
      taskId: currentTask.id,
      shipSymbol: commandShip.symbol,
      taskType: currentTask.type,
    });
  }

  const intelMeta: AcquirePricingDataTaskMeta = {
    route,
    routeIndex: 0,
  };
  const intelTask = createFleetTask({
    type: "ACQUIRE_PRICING_DATA",
    metadata: intelMeta,
  });
  assignFleetTask(intelTask.id, commandShip.symbol);
  assignTaskToShip(commandShip.symbol, {
    taskId: intelTask.id,
    role: getRoleForAssignment(commandShip.symbol, fallbackRole),
  });

  orchestratorLogger.info("Assigned COMMAND shipyard intel task", {
    shipSymbol: commandShip.symbol,
    taskId: intelTask.id,
    taskType: "ACQUIRE_PRICING_DATA",
    routeWaypoints: route.length,
  });
}

function canAffordShipPurchase(params: {
  credits: number;
  purchasePrice: number;
  shipPurchaseCreditFloor?: number;
}): boolean {
  const {
    credits,
    purchasePrice,
    shipPurchaseCreditFloor = SHIP_PURCHASE_CREDIT_FLOOR,
  } = params;
  return credits - purchasePrice >= shipPurchaseCreditFloor;
}

export async function tryPurchaseNextShip({
  ctx,
  ships,
  automatedSymbols,
  commandShip,
  phase,
  getRoleForAssignment,
}: TryPurchaseNextShipParams): Promise<void> {
  const automatedShips = ships.filter((s) => automatedSymbols.has(s.symbol));
  if (automatedShips.length === 0) return;

  const commandFrigate =
    commandShip && automatedSymbols.has(commandShip.symbol)
      ? commandShip
      : automatedShips.reduce((a, b) => (a.symbol < b.symbol ? a : b));

  const purchasePriority = expandPurchasePriority(ctx.settings.purchase.priority);
  const fallbackShipType = resolveFallbackShipType(automatedShips.length, purchasePriority);

  const roleRow = getShipRoleRow(commandFrigate.symbol);
  const currentTask =
    roleRow?.currentTaskId != null ? getFleetTask(roleRow.currentTaskId) : null;
  if (currentTask && !isPreemptableCommandTaskType(currentTask.type)) return;

  const waypoints =
    getCachedSystemWaypoints(commandFrigate.nav.systemSymbol, ctx.resetDate) ?? [];
  const shipyardWaypoints = waypoints.filter((wp) =>
    wp.traits.some((trait) => trait.symbol === "SHIPYARD")
  );

  if (shipyardWaypoints.length === 0) return;

  const shipyardIntelRoute = buildShipyardIntelRoute(shipyardWaypoints);

  // Trade-mode purchase priority: when trading is enabled, prefer SHIP_PROBE
  // (until all markets are covered) then SHIP_LIGHT_HAULER.
  const tradeModePreferred = buildTradeModePreferredShipTypes({
    ctx,
    waypoints,
    systemSymbol: commandFrigate.nav.systemSymbol,
    fallbackShipType,
    automatedShips,
  });
  const effectivePreferredShipTypes = tradeModePreferred ?? [fallbackShipType];

  // ── Per-system trader cap ─────────────────────────────────────────────────
  // Only enforced in trade mode (traderTeamsEnabled).
  // maxTraderShips specifically governs trading fleets.
  //
  // "Trader" = any trader-eligible ship in COMMAND's current system, excluding
  // COMMAND itself. Counts both SHUTTLEs and HAULERs already purchased.
  // When at cap: strip all trader-type ships from the candidate list and keep
  // only SHIP_PROBE purchases so sentinel coverage stays current.
  // When the filtered list is empty (probes also saturated): bail out entirely.
  const inTradeMode = tradeModePreferred !== null;
  let resolvedPreferredShipTypes = effectivePreferredShipTypes;

  if (inTradeMode) {
    const systemSymbol = commandFrigate.nav.systemSymbol;
    const sysSettings = getEffectiveSettings(ctx.settings, systemSymbol);
    const traderCap = sysSettings.trading.maxTraderShips;

    const tradersInSystem = ships.filter(
      (s) =>
        automatedSymbols.has(s.symbol) &&
        s.nav.systemSymbol === systemSymbol &&
        s.symbol !== commandFrigate.symbol &&
        isTraderEligible(s)
    ).length;

    if (tradersInSystem >= traderCap) {
      // At cap — probe purchases still allowed, all trader types removed
      resolvedPreferredShipTypes = effectivePreferredShipTypes.filter(
        (type) => type === "SHIP_PROBE"
      );

      orchestratorLogger.info("Trader cap reached — restricting purchases to probes only", {
        shipSymbol: commandFrigate.symbol,
        systemSymbol,
        tradersInSystem,
        traderCap,
        probeTypesRemaining: resolvedPreferredShipTypes.length,
      });

      if (resolvedPreferredShipTypes.length === 0) {
        // Probes also saturated — nothing to buy this tick
        return;
      }
    }
  }

  // Credits come from the top-of-tick snapshot. Previously fetched inline via
  // `client.GET("/my/agent")` — consolidated per the Snapshot → Plan → Execute
  // refactor. Plan phases must not perform any API GETs beyond snapshot data.
  const credits = ctx.snapshot.agent.credits;

  const shipyardPricingSnapshots = getLatestShipyardPricingSnapshotsForWaypoints(
    shipyardWaypoints.map((waypoint) => waypoint.symbol),
    ctx.resetDate
  );
  const listingsByWaypoint = new Map<
    string,
    ReadonlyArray<{ type: string; purchasePrice: number }>
  >();
  for (const [waypointSymbol, snapshot] of shipyardPricingSnapshots.entries()) {
    const listings = (snapshot.shipyard.ships ?? [])
      .map((listing) => ({
        type: String(listing.type),
        purchasePrice: Number(listing.purchasePrice),
      }))
      .filter(
        (listing) =>
          listing.type.length > 0 &&
          Number.isFinite(listing.purchasePrice) &&
          listing.purchasePrice > 0
      );

    if (listings.length > 0) {
      listingsByWaypoint.set(waypointSymbol, listings);
    }
  }

  const resolvedPurchase = resolvePurchaseTargetFromKnownShipyards({
    preferredShipTypes: resolvedPreferredShipTypes,
    shipyardWaypoints,
    listingsByWaypoint,
    shipX: commandFrigate.nav.route.destination.x,
    shipY: commandFrigate.nav.route.destination.y,
  });
  if (!resolvedPurchase) {
    assignCommandShipyardIntelTask({
      commandShip: commandFrigate,
      currentTask,
      route: shipyardIntelRoute,
      fallbackRole: roleRow?.role ?? "IDLE",
      getRoleForAssignment,
    });
    return;
  }

  if (
    !canAffordShipPurchase({
      credits,
      purchasePrice: resolvedPurchase.purchasePrice,
      shipPurchaseCreditFloor: ctx.settings.credits.shipPurchaseCreditFloor,
    })
  ) {
    return;
  }

  const meta: PurchaseTaskMeta = {
    targetShipyard: resolvedPurchase.targetShipyard,
    shipType: resolvedPurchase.shipType,
  };
  const purchaseFailureKey = buildPurchaseFailureKey(
    meta.targetShipyard,
    meta.shipType
  );

  // ── Prefer a stationed probe over COMMAND ──────────────────────────────────
  //
  // If a probe is already docked/orbiting at the target shipyard, delegate the
  // purchase to it. This keeps COMMAND on TRADE tasks without interruption once
  // probes have full shipyard coverage.
  //
  // COMMAND priority order (for future extensibility — add new task types to
  // isPreemptableCommandTaskType when a higher-priority role is needed):
  //   1. PURCHASE (ship buying)  ← handled here or delegated to probe
  //   2. ACQUIRE_PRICING_DATA    ← shipyard intel (only when no probe coverage)
  //   3. TRADE                   ← fallback (NOT in isPreemptableCommandTaskType;
  //      completes naturally before any new priority takes effect)
  const stationedProbe = findShipyardStationedProbe({
    ships,
    automatedSymbols,
    targetShipyard: resolvedPurchase.targetShipyard,
  });

  if (stationedProbe && !isShipTaskInBackoff(stationedProbe.symbol, purchaseFailureKey)) {
    const probeRoleRow = getShipRoleRow(stationedProbe.symbol);
    const probeCurrentTask =
      probeRoleRow?.currentTaskId != null
        ? getFleetTask(probeRoleRow.currentTaskId)
        : null;

    if (probeCurrentTask) {
      preemptCommandTask({
        taskId: probeCurrentTask.id,
        shipSymbol: stationedProbe.symbol,
        taskType: probeCurrentTask.type,
      });
    }

    const task = createFleetTask({ type: "PURCHASE", metadata: meta, priority: 8 });
    assignFleetTask(task.id, stationedProbe.symbol);
    assignTaskToShip(stationedProbe.symbol, {
      taskId: task.id,
      role: "BEACON", // Probes retain BEACON role
    });

    orchestratorLogger.info("Assigned PURCHASE task to stationed probe", {
      shipSymbol: stationedProbe.symbol,
      taskId: task.id,
      taskType: "PURCHASE",
      shipType: resolvedPurchase.shipType,
      targetWaypoint: resolvedPurchase.targetShipyard,
      preferredShipTypes: effectivePreferredShipTypes,
      purchasePrice: resolvedPurchase.purchasePrice,
    });
    return;
  }

  // ── Fall back to COMMAND ───────────────────────────────────────────────────
  if (isShipTaskInBackoff(commandFrigate.symbol, purchaseFailureKey)) return;

  if (currentTask && isPreemptableCommandTaskType(currentTask.type)) {
    preemptCommandTask({
      taskId: currentTask.id,
      shipSymbol: commandFrigate.symbol,
      taskType: currentTask.type,
    });
  }

  const task = createFleetTask({ type: "PURCHASE", metadata: meta, priority: 8 });
  assignFleetTask(task.id, commandFrigate.symbol);
  assignTaskToShip(commandFrigate.symbol, {
    taskId: task.id,
    role: getRoleForAssignment(commandFrigate.symbol, roleRow?.role ?? "IDLE"),
  });

  orchestratorLogger.info("Assigned PURCHASE task", {
    shipSymbol: commandFrigate.symbol,
    taskId: task.id,
    taskType: "PURCHASE",
    shipType: resolvedPurchase.shipType,
    targetWaypoint: resolvedPurchase.targetShipyard,
    preferredShipTypes: effectivePreferredShipTypes,
    purchasePrice: resolvedPurchase.purchasePrice,
  });
}

export const __test_only = {
  buildMissingShipyardIntelRoute,
  buildShipyardIntelRoute,
  shouldAssignCommandShipyardIntel,
  isCommandShipyardIntelTask,
  resolveFallbackShipType,
  resolvePurchaseTargetWithPrice,
  resolvePurchaseTargetFromKnownShipyards,
  canAffordShipPurchase,
};

// ─── Stationed-probe purchase executor ────────────────────────────────────────

/**
 * Find a probe that is already docked or orbiting at the target shipyard
 * waypoint and is available (idle or running ACQUIRE_PRICING_DATA).
 *
 * When found, the probe can execute the PURCHASE task without traveling,
 * which keeps the COMMAND ship free for TRADE tasks indefinitely.
 */
function findShipyardStationedProbe(params: {
  ships: Ship[];
  automatedSymbols: Set<string>;
  targetShipyard: string;
}): Ship | null {
  const { ships, automatedSymbols, targetShipyard } = params;

  for (const ship of ships) {
    if (!automatedSymbols.has(ship.symbol)) continue;
    if (!isProbe(ship)) continue;
    if (ship.nav.status === "IN_TRANSIT") continue;
    if (ship.nav.waypointSymbol !== targetShipyard) continue;

    const roleRow = getShipRoleRow(ship.symbol);
    const currentTask =
      roleRow?.currentTaskId != null ? getFleetTask(roleRow.currentTaskId) : null;

    // Available if idle or running ACQUIRE_PRICING_DATA (sentinel loop).
    // ACQUIRE_PRICING_DATA is always safe to preempt for a purchase.
    if (currentTask == null || currentTask.type === "ACQUIRE_PRICING_DATA") {
      return ship;
    }
  }

  return null;
}

// ─── Trade-mode purchase priority ─────────────────────────────────────────────

const TRADE_PROBE_SHIP_TYPE = "SHIP_PROBE";
/** Cheap early trader — 40 cargo, 300 fuel. Fields faster than a HAULER. */
const TRADE_SHUTTLE_SHIP_TYPE = "SHIP_LIGHT_SHUTTLE";
const TRADE_HAULER_SHIP_TYPE = "SHIP_LIGHT_HAULER";

/**
 * When trade mode is active (traderTeamsEnabled), return
 * a purchase priority list that:
 *  1. Puts probes first until all market/shipyard waypoints are covered.
 *  2. Buys SHUTTLE traders up to `haulerTransitionAt` for fast early income.
 *  3. Then buys LIGHT_HAULERs for larger cargo runs.
 *
 * Probe saturation includes both MARKETPLACE and SHIPYARD waypoints so that
 * the COMMAND ship never needs to leave a TRADE task to gather shipyard intel
 * once full probe coverage is achieved.
 *
 * Returns null when trade mode is not active so the caller can fall back to
 * the normal expansion priority.
 */
function buildTradeModePreferredShipTypes(params: {
  ctx: TickContext;
  waypoints: Waypoint[];
  systemSymbol: string;
  fallbackShipType: string;
  automatedShips: Ship[];
}): string[] | null {
  const { ctx, waypoints, systemSymbol, fallbackShipType, automatedShips } = params;

  if (!ctx.settings.fleet.traderTeamsEnabled) return null;

  // Count all waypoints that need a probe: marketplaces for trade route
  // scoring, and shipyards (even without a marketplace) for purchase intel.
  const probeTargetCount = waypoints.filter((wp) =>
    wp.traits.some((t) => t.symbol === "MARKETPLACE" || t.symbol === "SHIPYARD")
  ).length;

  const assignedProbeCount = getCoveredWaypointCountInSystem(systemSymbol);

  // Probes that were purchased this tick appear in `automatedShips` but haven't
  // been assigned to a waypoint by deployProbes yet (that runs after
  // tryPurchaseNextShip in the tick order).  Count them as pending coverage so
  // we don't immediately trigger another probe purchase before they're stationed.
  const assignedProbeSymbols = getAssignedProbeSymbolsInSystem(systemSymbol);
  const unstationedProbeCount = automatedShips.filter(
    (s) => isProbe(s) && !assignedProbeSymbols.has(s.symbol)
  ).length;

  const effectiveProbeCount = assignedProbeCount + unstationedProbeCount;
  const probesSaturated = probeTargetCount > 0 && effectiveProbeCount >= probeTargetCount;

  if (!probesSaturated) {
    return [TRADE_PROBE_SHIP_TYPE, TRADE_SHUTTLE_SHIP_TYPE, TRADE_HAULER_SHIP_TYPE, fallbackShipType];
  }

  // Count how many SHUTTLEs we already own (excluding COMMAND).
  const shuttleCount = automatedShips.filter(
    (s) => s.registration.role !== "COMMAND" && s.frame.symbol === "FRAME_SHUTTLE"
  ).length;

  if (shuttleCount < ctx.settings.purchase.haulerTransitionAt) {
    // Still building the cheap early-trader pool — prefer SHUTTLEs.
    return [TRADE_SHUTTLE_SHIP_TYPE, TRADE_HAULER_SHIP_TYPE, fallbackShipType];
  }

  return [TRADE_HAULER_SHIP_TYPE, fallbackShipType];
}
