import type {
  DeliverContractMeta,
  JettisonTaskMeta,
  RefuelTaskMeta,
  ScrapTaskMeta,
  SellTaskMeta,
  TickContext,
  ShipRole,
} from "@/lib/automation/types";
import {
  getBestNetSellMarketForCargo,
  getKnownSellMarketsForSymbol,
  getNearestReachableFuelSource,
} from "@/lib/automation/market-intelligence";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  assignFleetTask,
  assignTaskToShip,
  createFleetTask,
  recordShipTaskFailure,
  upsertShipRole,
} from "@/lib/db/fleet";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";

import {
  buildSellFailureKey,
  getSystemFromWaypointSymbol,
} from "@/lib/automation/fleet-orchestrator/helpers";
import type {
  OutstandingContractTerm,
  Ship,
} from "@/lib/automation/fleet-orchestrator/types";

const REFUEL_PRIORITY = 10;
const orchestratorLogger = createAutomationLogger("orchestrator");

interface TaskAssignerContext {
  ctx: TickContext;
  getRoleForAssignment: (shipSymbol: string, fallbackRole: ShipRole) => ShipRole;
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
    assignTaskToShip(ship.symbol, {
      taskId: task.id,
      role: deps.getRoleForAssignment(ship.symbol, "TRADER"),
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

export async function createAndAssignSellTask(
  deps: TaskAssignerContext,
  ship: Ship,
  tradeSymbols: string[],
  contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
): Promise<boolean> {
  // Score every marketplace against the ship's *entire* cargo hold and pick
  // the one with the highest net revenue (after fuel). This handles the
  // heterogeneous-cargo case (e.g. PLATINUM + COPPER purchased on a greedy
  // trade run, each with a different natural buyer): we go to whichever
  // market gives the best overall payout, and the sell task's tradeSymbols
  // list is narrowed to just what that market actually accepts.
  //
  // Symbols the chosen market doesn't accept stay in cargo; the orchestrator
  // reassigns another SELL task for them next tick once this one completes.
  const cargoForMarket = ship.cargo.inventory
    .filter((item) => item.symbol !== "FUEL" && item.units > 0)
    .filter((item) => tradeSymbols.includes(item.symbol))
    .map((item) => ({
      symbol:
        item.symbol as import("@/lib/api/types").components["schemas"]["TradeSymbol"],
      units: item.units,
    }));

  let bestMarket: string | null = null;
  let acceptedAtBestMarket: string[] = [];

  if (cargoForMarket.length > 0) {
    const match = getBestNetSellMarketForCargo({
      ship,
      cargo: cargoForMarket,
      resetDate: deps.ctx.resetDate,
      routingSettings: deps.ctx.settings.routing,
    });

    if (match) {
      // Trust the route planner. `getBestNetSellMarketForCargo` uses A* with
      // full multi-hop routing that already accounts for the ship's origin
      // being a fuel source (starts planning with full tank if at a CONFIRMED
      // or PLAUSIBLE fuel source) and rejects any route that requires DRIFT.
      //
      // The old belt-and-braces `isWaypointReachableWithCurrentFuel` check
      // was a single-hop straight-line estimate against stale
      // `ship.fuel.current` that could reject valid multi-hop CRUISE routes,
      // causing the REFUEL recovery loop diagnosed in
      // `.opencode/plans/refuel-recovery-loop-diagnosis.md`. Removed as part
      // of the phase-separated tick refactor — Plan phases now decide on the
      // basis of the route planner alone, and Execute phases (`tickShips`)
      // are the only place fresh state matters.
      const snapshot = getLatestMarketSnapshot(
        match.waypointSymbol,
        deps.ctx.resetDate
      );
      acceptedAtBestMarket = tradeSymbols.filter((sym) =>
        snapshot?.tradeGoods?.some(
          (g) =>
            g.symbol === sym &&
            (g.type === "IMPORT" || g.type === "EXCHANGE")
        )
      );

      // Guard: refuse to point the task at a market that accepts none of
      // the cargo. Falls through to the recovery ladder.
      if (acceptedAtBestMarket.length > 0) {
        bestMarket = match.waypointSymbol;
      }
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
        assignTaskToShip(ship.symbol, {
          taskId: task.id,
          role: deps.getRoleForAssignment(ship.symbol, "TRADER"),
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

  const meta: SellTaskMeta = {
    targetMarket: bestMarket,
    tradeSymbols: acceptedAtBestMarket,
  };
  const task = createFleetTask({ type: "SELL", metadata: meta });
  assignFleetTask(task.id, ship.symbol);
  assignTaskToShip(ship.symbol, {
    taskId: task.id,
    role: deps.getRoleForAssignment(ship.symbol, "TRADER"),
  });

  const unsoldSymbols = tradeSymbols.filter(
    (s) => !acceptedAtBestMarket.includes(s)
  );

  orchestratorLogger.info("Assigned SELL task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "SELL",
    targetMarket: bestMarket,
    tradeSymbols: acceptedAtBestMarket,
    unsoldSymbols: unsoldSymbols.length > 0 ? unsoldSymbols : undefined,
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
  assignTaskToShip(ship.symbol, {
    taskId: task.id,
    role: deps.getRoleForAssignment(ship.symbol, "TRADER"),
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
  assignTaskToShip(ship.symbol, {
    taskId: task.id,
    role: "BEACON",
  });

  orchestratorLogger.info("Assigned SCRAP task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "SCRAP",
    targetShipyard,
  });
}
