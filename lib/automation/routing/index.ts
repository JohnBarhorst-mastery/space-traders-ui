/**
 * Unified route planner — public barrel.
 *
 * Design doc: `.opencode/plans/unified-route-planner.md`.
 *
 * Callers should import from this module rather than reaching into
 * individual files, so we can refactor the internals without disruption.
 */

export { buildSystemGraph } from "./system-graph";
export {
  classifyFuelSources,
  classifyOne as classifyFuelSourceForWaypoint,
  fuelSourceHash,
} from "./fuel-sources";
export { planRoute } from "./planner";
export { evaluateRoundTrip } from "./round-trip";
export { refuelPlan } from "./refuel";
export { __resetRouteCacheForTests } from "./cache";
export type {
  FlightMode,
  FuelSourceTier,
  Route,
  RouteLeg,
  RouteRequest,
  RoundTripAssessment,
  ShipRoutingProfile,
  SystemGraph,
  Waypoint,
} from "./types";
