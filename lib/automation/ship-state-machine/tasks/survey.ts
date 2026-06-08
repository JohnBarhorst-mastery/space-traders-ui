import { createSurvey } from "@/lib/actions/ships";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { decideSurveyStep } from "@/lib/automation/tasks/survey-policy";
import type {
  FleetTask,
  SurveyTaskMeta,
  TickContext,
  TickResult,
} from "@/lib/automation/types";
import { updateNextTickAt } from "@/lib/db/fleet";
import {
  canSurvey,
  getCooldownRemaining,
  hasSurveyor,
} from "@/lib/ship-capabilities";

import {
  advanceTravelToWaypoint,
  ensureShipStatusAtWaypoint,
} from "../shared/navigation";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

type GetCurrentWaypoint = (
  ship: Ship,
  ctx: TickContext
) => components["schemas"]["Waypoint"] | null;

export async function tickSurvey(params: {
  ship: Ship;
  task: FleetTask;
  ctx: TickContext;
  getCurrentWaypoint: GetCurrentWaypoint;
}): Promise<TickResult> {
  const { ship, task, ctx, getCurrentWaypoint } = params;
  const meta = JSON.parse(task.metadata) as SurveyTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;
  const currentWaypoint = getCurrentWaypoint(ship, ctx);
  const decision = decideSurveyStep({
    ship,
    meta,
    cooldownRemaining: getCooldownRemaining(ship),
    hasSurveyorMount: hasSurveyor(ship),
    canSurveyAtWaypoint: currentWaypoint ? canSurvey(ship, currentWaypoint) : null,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "SURVEY",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "SURVEY",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "WAIT_COOLDOWN":
      return "continue";

    case "FAIL_NO_SURVEYOR":
      tickShipLogger.error("No surveyor mount - cannot SURVEY", {
        shipSymbol,
        taskType: "SURVEY",
      });
      return "failed";

    case "FAIL_CANNOT_SURVEY":
      tickShipLogger.error("Cannot survey at waypoint", {
        shipSymbol,
        taskType: "SURVEY",
        waypointSymbol: ship.nav.waypointSymbol,
      });
      return "failed";

    case "SURVEY": {
      const response = await createSurvey(shipSymbol);
      if (response.error) {
        tickShipLogger.error("Survey error", {
          shipSymbol,
          taskType: "SURVEY",
          message: response.error,
        });
        return "failed";
      }

      const cooldownSecs = response.cooldown?.remainingSeconds ?? 0;
      if (cooldownSecs > 0) {
        updateNextTickAt(shipSymbol, Date.now() + cooldownSecs * 1000);
      }

      updateTag("my-ships");

      return "complete";
    }

    default:
      return "continue";
  }
}
