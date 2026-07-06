import type {
  DeliverContractMeta,
  JettisonTaskMeta,
  MineTaskMeta,
  RefuelTaskMeta,
  ScrapTaskMeta,
  SellTaskMeta,
  SurveyTaskMeta,
  SiphonTaskMeta,
  TickContext,
  ShipRole,
} from "@/lib/automation/types";
import {
  getBestReachableSellMarket,
  getKnownSellMarketsForSymbol,
  getNearestReachableFuelSource,
} from "@/lib/automation/market-intelligence";
import { rankMinableGoods } from "@/lib/automation/trade-valuation";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  assignFleetTask,
  createFleetTask,
  recordShipTaskFailure,
  upsertShipRole,
} from "@/lib/db/fleet";
import {
  getFleetTeamById,
  getFleetTeamMembersByShips,
  updateFleetTeamStatus,
} from "@/lib/db/fleet-teams";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { findBestMiningWaypoint, waypointHasDeposit } from "@/lib/mining-utils";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";

import {
  buildSellFailureKey,
  getSystemFromWaypointSymbol,
} from "@/lib/automation/fleet-orchestrator/helpers";
import type {
  MinerTeamRoutingContext,
  OutstandingContractTerm,
  Ship,
  Waypoint,
} from "@/lib/automation/fleet-orchestrator/types";

const REFUEL_PRIORITY = 10;
const orchestratorLogger = createAutomationLogger("orchestrator");

interface TaskAssignerContext {
  ctx: TickContext;
  getRoleForAssignment: (shipSymbol: string, fallbackRole: ShipRole) => ShipRole;
}

function estimateFuelToWaypoint(ship: Ship, waypoint: Waypoint): number {
  if (ship.nav.waypointSymbol === waypoint.symbol) return 0;
  const shipX = ship.nav.route.destination.x;
  const shipY = ship.nav.route.destination.y;
  const dist = calcDistance(shipX, shipY, waypoint.x, waypoint.y);
  return calcFuelCost(dist, ship.nav.flightMode);
}

function canShipReachWaypointWithFuelCapacity(
  ship: Ship,
  waypoint: Waypoint,
  fuelCapacity: number
): boolean {
  return estimateFuelToWaypoint(ship, waypoint) <= fuelCapacity;
}

export function createAndAssignMinerHoldForHaulerTask(
  deps: TaskAssignerContext,
  ship: Ship,
  team?: MinerTeamRoutingContext
): void {
  const waypoint = team?.primaryMiningWaypoint ?? ship.nav.waypointSymbol;
  const isSiphonTeam = team?.teamType === "SIPHON";
  const taskType = isSiphonTeam ? "SIPHON" : "MINE";
  const task = createFleetTask({
    type: taskType,
    metadata: {
      targetWaypoint: waypoint,
      teamId: team?.teamId,
      teamBaseMarket: team?.baseMarketWaypoint,
      teamBaseContractWaypoint: team?.baseContractWaypoint ?? undefined,
      haulerSymbol: "PENDING_HAULER",
      waitingForHauler: true,
    } as MineTaskMeta | SiphonTaskMeta,
  });
  assignFleetTask(task.id, ship.symbol);
  upsertShipRole(ship.symbol, {
    role: deps.getRoleForAssignment(
      ship.symbol,
      isSiphonTeam ? "SIPHONER" : "MINER"
    ),
    currentTaskId: task.id,
  });
  orchestratorLogger.info("Holding cargo for hauler pickup", {
    shipSymbol: ship.symbol,
    waypointSymbol: waypoint,
    taskId: task.id,
    taskType,
  });
}

export async function createAndAssignDeliverContractTask(
  deps: TaskAssignerContext,
  ship: Ship,
  cargoSymbols: string[],
  contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
): Promise<boolean> {
  for (const symbol of cargoSymbols) {
    const terms = contractTermsBySymbol.get(symbol);
    if (!terms || terms.length === 0) continue;

    const shipSystem = ship.nav.systemSymbol;
    const deliverableTerm = terms.find((term) => {
      if (!term.destinationWaypoint) return false;
      const destinationSystem = getSystemFromWaypointSymbol(term.destinationWaypoint);
      return destinationSystem === shipSystem;
    });

    if (!deliverableTerm) continue;

    const term = deliverableTerm;
    const meta: DeliverContractMeta = {
      contractId: term.contractId,
      tradeSymbol: term.tradeSymbol,
      destinationWaypoint: term.destinationWaypoint,
      requiredUnitsSnapshot: term.unitsRemaining,
    };

    const task = createFleetTask({ type: "DELIVER_CONTRACT", metadata: meta });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, {
      role: deps.getRoleForAssignment(ship.symbol, "HAULER"),
      currentTaskId: task.id,
    });

    orchestratorLogger.info("Assigned DELIVER_CONTRACT task", {
      shipSymbol: ship.symbol,
      taskId: task.id,
      taskType: "DELIVER_CONTRACT",
      contractId: term.contractId,
      tradeSymbol: term.tradeSymbol,
      targetWaypoint: term.destinationWaypoint,
    });
    return true;
  }

  return false;
}

export async function createAndAssignMineTask(
  deps: TaskAssignerContext,
  ship: Ship,
  waypoints: Waypoint[],
  shipX: number,
  shipY: number,
  team?: MinerTeamRoutingContext
): Promise<boolean> {
  const systemSymbol = ship.nav.systemSymbol;
  const valuations = rankMinableGoods(systemSymbol, deps.ctx.resetDate);

  let depositSymbol: string | undefined;
  let targetWaypoint: string | undefined;

  if (team) {
    targetWaypoint = team.primaryMiningWaypoint;

    const targetWp = waypoints.find((wp) => wp.symbol === targetWaypoint);
    if (!targetWp) {
      orchestratorLogger.warn("Team primaryMiningWaypoint not in waypoint cache — resetting team to SETUP", {
        shipSymbol: ship.symbol,
        teamId: team.teamId,
        primaryMiningWaypoint: targetWaypoint,
        systemSymbol,
      });
      const teamRecord = getFleetTeamById(team.teamId);
      if (teamRecord) {
        updateFleetTeamStatus(team.teamId, "SETUP");
      }
      return false;
    }

    // Note: we intentionally skip the fuel-capacity check here. Mining drones
    // have only 80 fuel capacity — a freshly-purchased drone may be far from
    // the team's primaryMiningWaypoint and unable to CRUISE there on a full
    // tank. The MINE task executor handles this by switching to DRIFT mode
    // (cost = 1 fuel regardless of distance) for the initial positioning leg.
    if (!canShipReachWaypointWithFuelCapacity(ship, targetWp, ship.fuel.capacity)) {
      orchestratorLogger.info("Team mining waypoint requires DRIFT for initial positioning", {
        shipSymbol: ship.symbol,
        teamId: team.teamId,
        primaryMiningWaypoint: targetWaypoint,
        fuelCapacity: ship.fuel.capacity,
        distance: Math.round(estimateFuelToWaypoint(ship, targetWp)),
      });
      // Fall through — the MINE task executor will switch to DRIFT on first TRAVEL step.
    }

    const bestValuationForWaypoint = valuations.find((valuation) =>
      waypointHasDeposit(targetWp, valuation.tradeSymbol)
    );
    depositSymbol = bestValuationForWaypoint?.tradeSymbol;
  }

  if (!targetWaypoint) {
    for (const valuation of valuations) {
      const wp = findBestMiningWaypoint(
        waypoints,
        valuation.tradeSymbol,
        shipX,
        shipY
      );
      if (wp) {
        if (!canShipReachWaypointWithFuelCapacity(ship, wp, ship.fuel.capacity)) {
          continue;
        }

        depositSymbol = valuation.tradeSymbol;
        targetWaypoint = wp.symbol;
        break;
      }
    }
  }

  if (!targetWaypoint) {
    const wp = findBestMiningWaypoint(waypoints, "", shipX, shipY);
    if (!wp) {
      orchestratorLogger.info("No minable waypoints found - ship set to IDLE", {
        shipSymbol: ship.symbol,
        systemSymbol,
      });
      upsertShipRole(ship.symbol, { role: "IDLE" });
      return false;
    }

    if (!canShipReachWaypointWithFuelCapacity(ship, wp, ship.fuel.capacity)) {
      orchestratorLogger.info("Nearest minable waypoint unreachable at max fuel", {
        shipSymbol: ship.symbol,
        waypointSymbol: wp.symbol,
        fuelCapacity: ship.fuel.capacity,
      });
      upsertShipRole(ship.symbol, { role: "IDLE" });
      return false;
    }

    targetWaypoint = wp.symbol;
  }

  const targetWp = waypoints.find((wp) => wp.symbol === targetWaypoint);
  if (targetWp) {
    const cruiseFuelNeeded = estimateFuelToWaypoint(ship, targetWp);
    // When the mining waypoint is unreachable in CRUISE mode even on a full
    // tank, the MINE task executor will switch to DRIFT (cost = 1 fuel).
    // Use DRIFT cost for the pre-flight fuel check so we don't trigger an
    // unresolvable refuel loop where topping off never provides enough fuel.
    const willUseDrift = cruiseFuelNeeded > ship.fuel.capacity;
    const effectiveFuelNeeded = willUseDrift ? 1 : cruiseFuelNeeded;

    if (effectiveFuelNeeded > ship.fuel.current) {
      const reachableFuel = getNearestReachableFuelSource(
        ship,
        waypoints,
        deps.ctx.resetDate
      );
      const hasFuelCargo = ship.cargo.inventory.some(
        (item) => item.symbol === "FUEL" && item.units > 0
      );
      const refuelTarget =
        reachableFuel?.symbol ?? (hasFuelCargo ? ship.nav.waypointSymbol : null);

      if (refuelTarget) {
        const refuelTask = createFleetTask({
          type: "REFUEL",
          metadata: { targetWaypoint: refuelTarget } as RefuelTaskMeta,
          priority: REFUEL_PRIORITY,
        });
        assignFleetTask(refuelTask.id, ship.symbol);
        upsertShipRole(ship.symbol, {
          role: deps.getRoleForAssignment(ship.symbol, "MINER"),
          currentTaskId: refuelTask.id,
        });
        orchestratorLogger.info("Assigned REFUEL before MINE", {
          shipSymbol: ship.symbol,
          taskId: refuelTask.id,
          taskType: "REFUEL",
          targetWaypoint,
          waypointSymbol: refuelTarget,
          willUseDrift,
        });
        return true;
      }

      return false;
    }
  }

  const meta: MineTaskMeta = {
    targetWaypoint,
    depositSymbol,
    teamId: team?.teamId,
    teamBaseMarket: team?.baseMarketWaypoint,
    teamBaseContractWaypoint: team?.baseContractWaypoint ?? undefined,
  };
  const task = createFleetTask({ type: "MINE", metadata: meta });
  assignFleetTask(task.id, ship.symbol);
  upsertShipRole(ship.symbol, {
    role: deps.getRoleForAssignment(ship.symbol, "MINER"),
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned MINE task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "MINE",
    targetWaypoint,
    depositSymbol: depositSymbol ?? "ANY",
  });
  return true;
}

export async function createAndAssignSiphonTask(
  deps: TaskAssignerContext,
  ship: Ship,
  waypoints: Waypoint[],
  shipX: number,
  shipY: number,
  team?: MinerTeamRoutingContext
): Promise<boolean> {
  const siphonables = waypoints.filter((wp) => wp.type === "GAS_GIANT");
  if (siphonables.length === 0) {
    upsertShipRole(ship.symbol, { role: "IDLE" });
    return false;
  }

  let targetWaypoint: string | undefined;
  if (team) {
    targetWaypoint = team.primaryMiningWaypoint;
    const targetWp = waypoints.find((wp) => wp.symbol === targetWaypoint);
    if (!targetWp || targetWp.type !== "GAS_GIANT") {
      const teamRecord = getFleetTeamById(team.teamId);
      if (teamRecord) {
        updateFleetTeamStatus(team.teamId, "SETUP");
      }
      return false;
    }

    if (!canShipReachWaypointWithFuelCapacity(ship, targetWp, ship.fuel.capacity)) {
      return false;
    }
  }

  if (!targetWaypoint) {
    const nearest = siphonables
      .map((wp) => ({
        waypoint: wp,
        distance: calcDistance(shipX, shipY, wp.x, wp.y),
      }))
      .sort(
        (a, b) =>
          a.distance - b.distance ||
          a.waypoint.symbol.localeCompare(b.waypoint.symbol)
      )[0]?.waypoint;

    if (!nearest) {
      upsertShipRole(ship.symbol, { role: "IDLE" });
      return false;
    }

    if (!canShipReachWaypointWithFuelCapacity(ship, nearest, ship.fuel.capacity)) {
      return false;
    }

    targetWaypoint = nearest.symbol;
  }

  const targetWp = waypoints.find((wp) => wp.symbol === targetWaypoint);
  if (targetWp && estimateFuelToWaypoint(ship, targetWp) > ship.fuel.current) {
    const reachableFuel = getNearestReachableFuelSource(
      ship,
      waypoints,
      deps.ctx.resetDate
    );
    const hasFuelCargo = ship.cargo.inventory.some(
      (item) => item.symbol === "FUEL" && item.units > 0
    );
    const refuelTarget =
      reachableFuel?.symbol ?? (hasFuelCargo ? ship.nav.waypointSymbol : null);

    if (refuelTarget) {
      const refuelTask = createFleetTask({
        type: "REFUEL",
        metadata: { targetWaypoint: refuelTarget } as RefuelTaskMeta,
        priority: REFUEL_PRIORITY,
      });
      assignFleetTask(refuelTask.id, ship.symbol);
      upsertShipRole(ship.symbol, {
        role: deps.getRoleForAssignment(ship.symbol, "SIPHONER"),
        currentTaskId: refuelTask.id,
      });
      orchestratorLogger.info("Assigned REFUEL before SIPHON", {
        shipSymbol: ship.symbol,
        taskId: refuelTask.id,
        taskType: "REFUEL",
        targetWaypoint,
        waypointSymbol: refuelTarget,
      });
      return true;
    }

    return false;
  }

  const meta: SiphonTaskMeta = {
    targetWaypoint,
    teamId: team?.teamId,
    teamBaseMarket: team?.baseMarketWaypoint,
    teamBaseContractWaypoint: team?.baseContractWaypoint ?? undefined,
  };
  const task = createFleetTask({ type: "SIPHON", metadata: meta });
  assignFleetTask(task.id, ship.symbol);
  upsertShipRole(ship.symbol, {
    role: deps.getRoleForAssignment(ship.symbol, "SIPHONER"),
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned SIPHON task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "SIPHON",
    targetWaypoint,
    depositSymbol: "ANY",
  });
  return true;
}

export async function createAndAssignSurveyTask(
  deps: TaskAssignerContext,
  ship: Ship,
  targetWaypoint: string
): Promise<void> {
  const meta: SurveyTaskMeta = { targetWaypoint, returnToTask: "MINE" };
  const task = createFleetTask({ type: "SURVEY", metadata: meta });
  assignFleetTask(task.id, ship.symbol);
  upsertShipRole(ship.symbol, {
    role: deps.getRoleForAssignment(ship.symbol, "MINER"),
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned SURVEY task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "SURVEY",
    targetWaypoint,
  });
}

export async function createAndAssignSellTask(
  deps: TaskAssignerContext,
  ship: Ship,
  tradeSymbols: string[],
  contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
): Promise<boolean> {
  let bestMarket: string | null = null;

  for (const sym of tradeSymbols) {
    const result = getBestReachableSellMarket(sym, ship, deps.ctx.resetDate);
    if (result) {
      bestMarket = result.waypointSymbol;
      break;
    }
  }

  if (!bestMarket) {
    const failureKey = buildSellFailureKey(tradeSymbols);

    const knownMatches = tradeSymbols.flatMap((sym) =>
      getKnownSellMarketsForSymbol(sym, ship, deps.ctx.resetDate)
    );
    const hasKnownButUnreachableMarket = knownMatches.length > 0;
    const hasMarketReachableAtFullTank = knownMatches.some(
      (match) => match.fuelRequired <= ship.fuel.capacity
    );

    if (hasKnownButUnreachableMarket) {
      if (!hasMarketReachableAtFullTank) {
        await createAndAssignJettisonTask(deps, ship, tradeSymbols, contractTermsBySymbol);

        recordShipTaskFailure({
          shipSymbol: ship.symbol,
          failureKey,
          message:
            "Known sell markets are unreachable even at max fuel; assigned JETTISON",
        });

        orchestratorLogger.warn(
          "Sell markets unreachable at max fuel; assigned JETTISON",
          {
            shipSymbol: ship.symbol,
            tradeSymbols,
            fuelCapacity: ship.fuel.capacity,
          }
        );
        return true;
      }

      const waypoints =
        getCachedSystemWaypoints(ship.nav.systemSymbol, deps.ctx.resetDate) ?? [];
      const reachableFuel = getNearestReachableFuelSource(
        ship,
        waypoints,
        deps.ctx.resetDate
      );

      const hasFuelCargo = ship.cargo.inventory.some(
        (item) => item.symbol === "FUEL" && item.units > 0
      );

      const refuelTarget =
        reachableFuel?.symbol ?? (hasFuelCargo ? ship.nav.waypointSymbol : null);

      if (refuelTarget) {
        const task = createFleetTask({
          type: "REFUEL",
          metadata: { targetWaypoint: refuelTarget } as RefuelTaskMeta,
          priority: REFUEL_PRIORITY,
        });
        assignFleetTask(task.id, ship.symbol);
        upsertShipRole(ship.symbol, {
          role: deps.getRoleForAssignment(ship.symbol, "HAULER"),
          currentTaskId: task.id,
        });

        recordShipTaskFailure({
          shipSymbol: ship.symbol,
          failureKey,
          message:
            "No reachable sell market with current fuel; assigned REFUEL recovery",
        });

        orchestratorLogger.warn(
          "No reachable sell market with current fuel; assigned REFUEL recovery",
          {
            shipSymbol: ship.symbol,
            tradeSymbols,
            taskId: task.id,
            taskType: "REFUEL",
            targetWaypoint: refuelTarget,
          }
        );
        return true;
      }

      const tracked = recordShipTaskFailure({
        shipSymbol: ship.symbol,
        failureKey,
        message: "No reachable sell market and no reachable fuel source",
      });

      orchestratorLogger.warn("No reachable sell market; entering backoff", {
        shipSymbol: ship.symbol,
        tradeSymbols,
        backoffSeconds: Math.max(
          0,
          Math.ceil((tracked.backoffUntil - Date.now()) / 1000)
        ),
      });
      return false;
    }

    await createAndAssignJettisonTask(deps, ship, tradeSymbols, contractTermsBySymbol);

    orchestratorLogger.info("No sell market found; assigned JETTISON", {
      shipSymbol: ship.symbol,
      tradeSymbols,
    });
    return true;
  }

  const meta: SellTaskMeta = { targetMarket: bestMarket, tradeSymbols };
  const teamMember = getFleetTeamMembersByShips([ship.symbol])[0];
  if (teamMember) {
    const team = getFleetTeamById(teamMember.teamId);
    if (team && (team.type === "MINER" || team.type === "SIPHON")) {
      meta.teamId = team.id;
      meta.teamBaseMarket = team.baseMarketWaypoint;
      meta.teamBaseContractWaypoint = team.baseContractWaypoint ?? undefined;
      meta.targetMarket = team.baseMarketWaypoint;
    }
  }
  const task = createFleetTask({ type: "SELL", metadata: meta });
  assignFleetTask(task.id, ship.symbol);
  upsertShipRole(ship.symbol, {
    role: deps.getRoleForAssignment(ship.symbol, "HAULER"),
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned SELL task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "SELL",
    targetMarket: bestMarket,
    tradeSymbols,
  });
  return true;
}

export async function createAndAssignJettisonTask(
  deps: TaskAssignerContext,
  ship: Ship,
  tradeSymbols: string[],
  contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
): Promise<void> {
  const keepSymbols = tradeSymbols.filter((symbol) =>
    contractTermsBySymbol.has(symbol)
  );
  const jettisonSymbols = tradeSymbols.filter(
    (symbol) => symbol !== "FUEL" && !keepSymbols.includes(symbol)
  );

  if (jettisonSymbols.length === 0) {
    upsertShipRole(ship.symbol, {
      role: deps.getRoleForAssignment(ship.symbol, "IDLE"),
    });
    return;
  }

  const meta: JettisonTaskMeta = {
    tradeSymbols: jettisonSymbols,
    keepSymbols,
  };

  const task = createFleetTask({ type: "JETTISON", metadata: meta });
  assignFleetTask(task.id, ship.symbol);
  upsertShipRole(ship.symbol, {
    role: deps.getRoleForAssignment(ship.symbol, "HAULER"),
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned JETTISON task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "JETTISON",
    tradeSymbols: jettisonSymbols,
    keepSymbols,
  });
}

/**
 * Assign a SCRAP task to a ship, sending it to the given shipyard to be
 * permanently scrapped and receive credits in return.
 *
 * Used by the probe deployment logic when a probe has no uncovered waypoints
 * to monitor (excess probe purchased due to tick ordering lag).
 */
export function createAndAssignScrapTask(
  ship: Ship,
  targetShipyard: string
): void {
  const meta: ScrapTaskMeta = { targetWaypoint: targetShipyard };
  const task = createFleetTask({ type: "SCRAP", metadata: meta });
  assignFleetTask(task.id, ship.symbol);
  upsertShipRole(ship.symbol, {
    role: "SCOUT",
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned SCRAP task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "SCRAP",
    targetShipyard,
  });
}
