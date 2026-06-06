import "server-only";

import { updateTag } from "next/cache";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";
import type {
  FleetTask,
  TickContext,
  TickResult,
  MineTaskMeta,
  SellTaskMeta,
  DeliverContractMeta,
  RefuelTaskMeta,
  RepairTaskMeta,
} from "@/lib/automation/types";
import { getCooldownRemaining, canSurvey } from "@/lib/ship-capabilities";
import { pickBestSurvey, storedSurveyToApiSurvey } from "@/lib/mining-utils";
import {
  getSurveysForWaypoint,
  deleteSurveyBySignature,
  saveSurveys,
} from "@/lib/db/surveys";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";

type Ship = components["schemas"]["Ship"];

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Return the Waypoint object for the ship's current nav position using the
 * SQLite waypoint cache. Returns null when the system cache is not populated.
 */
function getCurrentWaypoint(ship: Ship, ctx: TickContext) {
  const waypoints = getCachedSystemWaypoints(
    ship.nav.systemSymbol,
    ctx.resetDate
  );
  if (!waypoints) return null;
  return waypoints.find((wp) => wp.symbol === ship.nav.waypointSymbol) ?? null;
}

// ─── Task tick handlers ───────────────────────────────────────────────────────

async function tickMine(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as MineTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  // Waiting for transit to complete
  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // Fuel critically low — fail so the orchestrator can schedule a REFUEL task
  const fuelFraction =
    ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;
  if (fuelFraction < 0.15) {
    console.warn(
      `[tickShip] ${shipSymbol} fuel low (${Math.round(fuelFraction * 100)}%) — failing MINE to trigger REFUEL`
    );
    return "failed";
  }

  // ── Navigate to targetWaypoint ───────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} orbit error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    } else {
      // IN_ORBIT → navigate
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetWaypoint },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} navigate error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetWaypoint — ensure IN_ORBIT ──────────────────────────────────
  if (ship.nav.status === "DOCKED") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      console.error(`[tickShip] ${shipSymbol} orbit error:`, formatApiError(error));
      return "failed";
    }
    updateTag("my-ships");
    return "continue";
  }

  // Now IN_ORBIT at targetWaypoint
  if (getCooldownRemaining(ship) > 0) return "continue";

  // Contract check: if contractId is set and cargo has target goods at capacity → deliver
  if (meta.contractId && meta.depositSymbol) {
    const heldUnits =
      ship.cargo.inventory.find((i) => i.symbol === meta.depositSymbol)
        ?.units ?? 0;
    if (heldUnits > 0 && ship.cargo.units >= ship.cargo.capacity) {
      return "complete"; // orchestrator will assign DELIVER_CONTRACT
    }
  }

  // Cargo full → orchestrator assigns SELL (or DELIVER_CONTRACT if contractId set)
  if (ship.cargo.units >= ship.cargo.capacity) {
    return "complete";
  }

  // ── Extraction logic ─────────────────────────────────────────────────────
  if (meta.depositSymbol) {
    const currentWaypoint = getCurrentWaypoint(ship, ctx);
    const surveys = getSurveysForWaypoint(ship.nav.waypointSymbol);
    const bestSurvey = pickBestSurvey(surveys, meta.depositSymbol);

    if (bestSurvey) {
      // Use targeted survey for better yield
      const { error } = await client.POST(
        "/my/ships/{shipSymbol}/extract/survey",
        {
          params: { path: { shipSymbol } },
          body: storedSurveyToApiSurvey(bestSurvey),
        }
      );
      if (error) {
        const errMsg = formatApiError(error);
        if (
          errMsg.toLowerCase().includes("exhaust") ||
          errMsg.toLowerCase().includes("expir")
        ) {
          // Survey exhausted or expired — remove it and try again next tick
          deleteSurveyBySignature(bestSurvey.signature);
          return "continue";
        }
        console.error(`[tickShip] ${shipSymbol} extract/survey error:`, errMsg);
        return "failed";
      }
      updateTag("my-ships");
      return "continue";
    } else if (currentWaypoint && canSurvey(ship, currentWaypoint)) {
      // No good survey available — create one
      const { data, error } = await client.POST(
        "/my/ships/{shipSymbol}/survey",
        { params: { path: { shipSymbol } } }
      );
      if (error) {
        console.error(`[tickShip] ${shipSymbol} survey error:`, formatApiError(error));
        return "failed";
      }
      saveSurveys(data.data.surveys);
      updateTag("my-ships");
      return "continue";
    } else {
      // No surveyor mount — plain extract
      const { error } = await client.POST("/my/ships/{shipSymbol}/extract", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} extract error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
      return "continue";
    }
  } else {
    // No depositSymbol target — plain extract whatever comes out
    const { error } = await client.POST("/my/ships/{shipSymbol}/extract", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      console.error(`[tickShip] ${shipSymbol} extract error:`, formatApiError(error));
      return "failed";
    }
    updateTag("my-ships");
    return "continue";
  }
}

async function tickSell(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as SellTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // ── Navigate to targetMarket ─────────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetMarket) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) return "failed";
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetMarket },
      });
      if (error) return "failed";
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetMarket — dock ───────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) return "failed";
    updateTag("my-ships");
    return "continue";
  }

  // ── DOCKED at market — sell one item per tick ────────────────────────────
  const sellable = meta.tradeSymbols
    ? ship.cargo.inventory.filter((item) =>
        meta.tradeSymbols!.includes(item.symbol)
      )
    : ship.cargo.inventory.filter((item) => item.symbol !== "FUEL");

  if (sellable.length === 0) return "complete";

  const item = sellable[0];
  const { error } = await client.POST("/my/ships/{shipSymbol}/sell", {
    params: { path: { shipSymbol } },
    body: { symbol: item.symbol, units: item.units },
  });
  if (error) {
    console.error(`[tickShip] ${shipSymbol} sell error:`, formatApiError(error));
    return "failed";
  }
  updateTag("my-ships");
  updateTag("my-agent"); // credits change when selling
  return "continue"; // sell remaining items one tick at a time
}

async function tickDeliverContract(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as DeliverContractMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // ── Navigate to destinationWaypoint ─────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.destinationWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) return "failed";
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.destinationWaypoint },
      });
      if (error) return "failed";
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At destination — dock ────────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) return "failed";
    updateTag("my-ships");
    return "continue";
  }

  // ── DOCKED at destination — deliver ──────────────────────────────────────
  const cargoItem = ship.cargo.inventory.find(
    (item) => item.symbol === meta.tradeSymbol
  );
  const units = cargoItem?.units ?? 0;

  if (units === 0) {
    console.error(
      `[tickShip] ${shipSymbol} has no ${meta.tradeSymbol} to deliver`
    );
    return "failed";
  }

  const { data, error } = await client.POST(
    "/my/contracts/{contractId}/deliver",
    {
      params: { path: { contractId: meta.contractId } },
      body: { shipSymbol, tradeSymbol: meta.tradeSymbol, units },
    }
  );
  if (error) {
    console.error(
      `[tickShip] ${shipSymbol} deliver contract error:`,
      formatApiError(error)
    );
    return "failed";
  }
  updateTag("my-contracts");
  updateTag("my-ships"); // cargo changes after delivery

  // Check if all delivery terms are fulfilled
  const contract = data.data.contract;
  const isFulfilled =
    contract.terms.deliver?.every(
      (d) => d.unitsFulfilled >= d.unitsRequired
    ) ?? false;

  return isFulfilled ? "complete" : "continue";
}

async function tickRefuel(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as RefuelTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // ── Navigate to targetWaypoint ───────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) return "failed";
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetWaypoint },
      });
      if (error) return "failed";
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetWaypoint — dock ─────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) return "failed";
    updateTag("my-ships");
    return "continue";
  }

  // ── DOCKED — refuel from market ──────────────────────────────────────────
  const { error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
    params: { path: { shipSymbol } },
  });
  if (error) {
    console.error(`[tickShip] ${shipSymbol} refuel error:`, formatApiError(error));
    return "failed";
  }
  updateTag("my-ships");
  updateTag("my-agent"); // credits change when buying fuel
  return "complete";
}

async function tickRepair(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as RepairTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // ── Navigate to targetWaypoint ───────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) return "failed";
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetWaypoint },
      });
      if (error) return "failed";
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetWaypoint — dock ─────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) return "failed";
    updateTag("my-ships");
    return "continue";
  }

  // ── DOCKED — repair ──────────────────────────────────────────────────────
  const { error } = await client.POST("/my/ships/{shipSymbol}/repair", {
    params: { path: { shipSymbol } },
  });
  if (error) {
    console.error(`[tickShip] ${shipSymbol} repair error:`, formatApiError(error));
    return "failed";
  }
  updateTag("my-ships");
  return "complete";
}

// ─── Main export ──────────────────────────────────────────────────────────────

/**
 * Execute one tick for a ship against its current task.
 *
 * Performs at most one API action per call, then returns.
 * The automation loop calls this every tick for each automated ship.
 */
export async function tickShip(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  try {
    switch (task.type) {
      case "MINE":
        return await tickMine(ship, task, ctx);
      case "SELL":
        return await tickSell(ship, task, ctx);
      case "DELIVER_CONTRACT":
        return await tickDeliverContract(ship, task, ctx);
      case "REFUEL":
        return await tickRefuel(ship, task, ctx);
      case "REPAIR":
        return await tickRepair(ship, task, ctx);
      default: {
        const exhaustiveCheck: never = task.type;
        console.error(`[tickShip] Unknown task type: ${exhaustiveCheck}`);
        return "failed";
      }
    }
  } catch (err) {
    console.error(`[tickShip] ${ship.symbol} unexpected error:`, err);
    return "failed";
  }
}
