import type { TaskRouteState } from "@/lib/automation/types";
import { updateFleetTaskMetadata } from "@/lib/db/fleet";

export type RouteMetaCarrier = { routeState?: TaskRouteState };

export function updateTaskRouteState<T extends RouteMetaCarrier>(
  taskId: number,
  meta: T,
  routeState: TaskRouteState | undefined
): void {
  updateFleetTaskMetadata(taskId, {
    ...meta,
    routeState,
  });
}

export function clearTaskRouteStateIfPresent<T extends RouteMetaCarrier>(
  taskId: number,
  meta: T
): void {
  if (!meta.routeState) return;
  updateTaskRouteState(taskId, meta, undefined);
}
