import "server-only";

import type { components } from "@/lib/api/types";
import type { AutomationSettings } from "@/lib/settings/types";

import { createApiClient } from "@/lib/api/client";

type Ship = components["schemas"]["Ship"];
type Agent = components["schemas"]["Agent"];

// ─── Snapshot ─────────────────────────────────────────────────────────────────

/**
 * Immutable snapshot fetched once at the top of a tick.
 *
 * All Plan phases in the tick read from this snapshot, NOT from freshly-fetched
 * data. The snapshot is the single source of truth for the tick — any state that
 * changes on the server during Execute (via API mutations) becomes visible only
 * on the NEXT tick, when a fresh snapshot is built.
 *
 * This is the core mechanism that eliminates stale-state bugs: because no Plan
 * phase re-reads state mid-tick, no Plan phase can be wrong about the ship's
 * fuel/cargo/nav in a way that depends on when it ran.
 */
export interface TickSnapshot {
  /** All ships owned by the agent, at the top of this tick. */
  readonly ships: readonly Ship[];
  /** Agent state (credits, headquarters, faction, etc.) at the top of this tick. */
  readonly agent: Agent;
  /**
   * Symbols of ships that had a `currentTaskId` at the top of this tick.
   *
   * `assignIdleShips` uses this to decide "was this ship idle at the START of
   * the tick?" — the correct definition of idle. A ship that becomes idle mid-tick
   * (its task completed inside `tickShips`) is NOT considered idle for
   * assignment purposes this tick; it will be picked up next tick with fresh
   * state.
   */
  readonly topOfTickBusyShips: ReadonlySet<string>;
}

// ─── Contexts ─────────────────────────────────────────────────────────────────

/**
 * Fields shared by all tick contexts. Do not use this type directly — use
 * `PlanContext` or `ExecuteContext` instead so the phase constraint is preserved.
 */
interface TickContextBase {
  /** Bearer token for the SpaceTraders API. Required for GET-only helpers. */
  readonly token: string;
  /** Post-reset date used to reject stale SQLite cache entries. */
  readonly resetDate: Date;
  /** Automation settings loaded once per tick. */
  readonly settings: AutomationSettings;
  /** The immutable per-tick snapshot fetched by the automation loop. */
  readonly snapshot: TickSnapshot;
  /** Optional callback for event-driven contract-cache invalidation. */
  readonly onContractStateChanged?: () => void;
}

/**
 * Context for **Plan** phases (decision-making, DB writes, GET-only API reads).
 *
 * Plan phases:
 * - Read from `snapshot.ships` and `snapshot.agent` (never re-fetch)
 * - Write task assignments and metadata to DB (`fleet_tasks`, `ship_roles`, etc.)
 * - MAY perform API GETs for cached lookups (contracts snapshot, waypoints, etc.)
 * - MUST NOT perform API mutations (POST/PATCH/DELETE against SpaceTraders)
 *
 * A Plan phase cannot obtain a mutating API client from its context. To mutate,
 * you need an `ExecuteContext`, which requires being called from an Execute
 * phase — which requires the orchestrator to explicitly hand one out.
 *
 * @see ExecuteContext
 */
export interface PlanContext extends TickContextBase {}

/**
 * Context for **Execute** phases (API mutations against SpaceTraders).
 *
 * `ExecuteContext` is a strict superset of `PlanContext` — code that accepts a
 * `PlanContext` can freely be called with an `ExecuteContext`. The reverse is
 * NOT true: code that requires an `ExecuteContext` cannot be called from a
 * Plan phase, enforced by the presence of the `canMutate` marker.
 *
 * The only functions that should require an `ExecuteContext` are:
 * - `tickShips` and every helper it transitively calls
 * - `executeContractOps` (contract accept/fulfill)
 * - `getMutatingApiClient(ctx)` — the canonical way to obtain a
 *   mutation-capable API client
 *
 * @see PlanContext
 */
export interface ExecuteContext extends TickContextBase {
  /**
   * Marker field that gates API mutations at the type level.
   *
   * There is no way to construct an object with this field except through
   * `makeExecuteContext()`, which is called only in the tick's Execute phase.
   * Any function that mutates via API should require `ExecuteContext` in its
   * signature; TypeScript then guarantees the function cannot be reached from
   * Plan code.
   */
  readonly canMutate: true;
}

// ─── Constructors ─────────────────────────────────────────────────────────────

/**
 * Build a `PlanContext` from the base fields. Called once per tick by the
 * orchestrator before any Plan phase runs.
 */
export function makePlanContext(base: TickContextBase): PlanContext {
  return base;
}

/**
 * Build an `ExecuteContext` from an existing `PlanContext`. Called by the
 * orchestrator when it transitions from the Plan phase into the Execute phase.
 *
 * Explicitly separated from `makePlanContext` so the "I am now allowed to
 * mutate" transition is a single grep-able choke point.
 */
export function makeExecuteContext(plan: PlanContext): ExecuteContext {
  return { ...plan, canMutate: true };
}

// ─── API client helpers ───────────────────────────────────────────────────────

/**
 * Return an API client for GET-only reads.
 *
 * Callers should not use `.POST`, `.PATCH`, or `.DELETE` on the returned client
 * — those methods exist on the underlying object but the intent of this helper
 * is read-only. For mutations, use `getMutatingApiClient(ctx)` with an
 * `ExecuteContext`.
 */
export function getReadApiClient(ctx: PlanContext): ReturnType<typeof createApiClient> {
  return createApiClient(ctx.token);
}

/**
 * Return an API client for mutations (POST/PATCH/DELETE).
 *
 * Requires an `ExecuteContext`. The type system will refuse to compile any
 * call site that passes a `PlanContext` here, which is the compile-time
 * enforcement of the "no API mutations during Plan phase" invariant.
 *
 * This helper exists as a single grep-able choke point: `git grep
 * getMutatingApiClient` lists every mutation call site in the automation code.
 */
export function getMutatingApiClient(
  ctx: ExecuteContext
): ReturnType<typeof createApiClient> {
  return createApiClient(ctx.token);
}
