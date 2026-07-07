import "server-only";

import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  deleteContractState,
  deleteContractTerms,
  getAcceptedContractTermRows,
  getContractStateRow,
  getContractTermRows,
  listActiveContracts,
  listContractsByStatus,
  markContractsExpiredIfPastDeadline,
  updateContractStatus,
  upsertContractState,
  upsertContractTerm,
  type ContractStateRow,
  type ContractStatus,
  type ContractStrategy,
  type ContractTermRow,
} from "@/lib/db/contracts";

type ApiContract = components["schemas"]["Contract"];

const stateLogger = createAutomationLogger("contract-state");

// ─── Derived types ────────────────────────────────────────────────────────────

/**
 * A single unit of contract-fulfillable work: a specific trade good with an
 * outstanding quantity needed at a specific destination.
 *
 * Consumed by the trade route ranker (Phase 4) to inject synthetic contract
 * sell endpoints, and by the SELL protection filter to prevent traders from
 * selling goods needed for a contract.
 */
export interface OutstandingNeed {
  contractId: string;
  tradeSymbol: string;
  destinationSymbol: string;
  /** unitsRequired - unitsFulfilled - reserved-by-active-plans */
  unitsRemaining: number;
  /** contract.terms.payment.onFulfilled / total units across all terms */
  pricePerUnit: number;
  /** deadline in unix ms — for triage under time pressure */
  expiresAt: number;
}

// ─── Time parsing helpers ─────────────────────────────────────────────────────

function parseIsoOrNull(iso: string | undefined | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

// ─── Status projection ────────────────────────────────────────────────────────

/**
 * Compute the status a contract should have based on its server flags, its
 * deadline, and whatever local status we already have.
 *
 * Precedence:
 *   - Server `fulfilled` → FULFILLED
 *   - Server `accepted` + deadline passed → EXPIRED
 *   - Server `accepted` → ACCEPTED
 *   - Deadline passed → EXPIRED (unaccepted contracts also just clear)
 *   - Otherwise, preserve local REJECTED/ABANDONED marks; else OFFERED
 */
function projectStatus(
  server: ApiContract,
  local: ContractStateRow | null,
  now: number
): ContractStatus {
  if (server.fulfilled) return "FULFILLED";

  const deadlineMs = parseIsoOrNull(server.terms.deadline);
  const expired = deadlineMs !== null && deadlineMs < now;

  if (server.accepted) {
    return expired ? "EXPIRED" : "ACCEPTED";
  }

  // Preserve locally-set REJECTED/ABANDONED so we don't repeatedly re-evaluate
  // contracts we've already turned down (until their deadline or the server
  // clears them).
  if (local?.status === "REJECTED" || local?.status === "ABANDONED") {
    return local.status;
  }

  if (expired) return "EXPIRED";
  return "OFFERED";
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Read the local state row for a contract (does not hit the API).
 */
export function getContractState(contractId: string): ContractStateRow | null {
  return getContractStateRow(contractId);
}

/**
 * Return OFFERED + ACCEPTED contracts. Excludes FULFILLED/EXPIRED/REJECTED
 * for the common "what are we working on right now" query.
 */
export { listActiveContracts };

/**
 * Reconcile local `contract_state` rows with the current server snapshot.
 *
 * Called at startup (drift recovery) and after any state-mutating API call
 * (accept/deliver/fulfill/negotiate). No behavior change is triggered — this
 * only writes local rows.
 *
 * Removes local rows for contracts the server no longer returns and that we
 * had marked as OFFERED (they were withdrawn / expired without being touched
 * by us). Preserves rows for contracts still present.
 */
export function reconcileFromServer(contracts: ApiContract[]): void {
  const now = Date.now();
  const serverIds = new Set(contracts.map((c) => c.id));

  for (const contract of contracts) {
    const existing = getContractStateRow(contract.id);
    const status = projectStatus(contract, existing, now);
    const acceptedAt =
      status === "ACCEPTED" || status === "FULFILLED" || status === "EXPIRED"
        ? existing?.acceptedAt ?? (contract.accepted ? now : null)
        : null;
    const fulfilledAt =
      status === "FULFILLED" ? existing?.fulfilledAt ?? now : null;

    upsertContractState({
      contractId: contract.id,
      factionSymbol: contract.factionSymbol,
      type: contract.type,
      status,
      acceptedAt,
      fulfilledAt,
      expiresAt: parseIsoOrNull(contract.terms.deadline) ?? now,
      deadlineToAcceptAt: parseIsoOrNull(contract.deadlineToAccept),
      onAcceptedCredits: contract.terms.payment.onAccepted,
      onFulfilledCredits: contract.terms.payment.onFulfilled,
      strategy: existing?.strategy ?? null,
      projectedNetProfit: existing?.projectedNetProfit ?? null,
      projectedCost: existing?.projectedCost ?? null,
      notes: existing?.notes ?? null,
    });

    // Refresh terms — the server is authoritative for units.
    const terms = contract.terms.deliver ?? [];
    // We do not delete-then-insert to preserve last_synced_at; upsert is fine.
    for (const term of terms) {
      upsertContractTerm({
        contractId: contract.id,
        tradeSymbol: term.tradeSymbol,
        destinationSymbol: term.destinationSymbol,
        unitsRequired: term.unitsRequired,
        unitsFulfilled: term.unitsFulfilled,
      });
    }
  }

  // Prune OFFERED rows the server no longer returns — those were withdrawn or
  // expired-before-we-acted. Keep REJECTED/ABANDONED as memory (they still
  // occupied a slot at some point) unless we've also lost them server-side,
  // in which case drop the row so we can reconsider a similar contract next
  // time it appears.
  const orphanIds = listContractsByStatus([
    "OFFERED",
    "REJECTED",
    "ABANDONED",
  ])
    .filter((row) => !serverIds.has(row.contractId))
    .map((row) => row.contractId);

  for (const contractId of orphanIds) {
    deleteContractState(contractId);
  }
}

/**
 * Called after a successful `POST /my/contracts/{id}/accept`. Persists the
 * accepted status and (optionally) the acceptance strategy + projections.
 */
export function recordAccept(params: {
  contract: ApiContract;
  strategy?: ContractStrategy;
  projectedNetProfit?: number | null;
  projectedCost?: number | null;
  notes?: string | null;
}): void {
  const { contract } = params;
  const now = Date.now();
  const existing = getContractStateRow(contract.id);

  upsertContractState({
    contractId: contract.id,
    factionSymbol: contract.factionSymbol,
    type: contract.type,
    status: "ACCEPTED",
    acceptedAt: existing?.acceptedAt ?? now,
    fulfilledAt: null,
    expiresAt: parseIsoOrNull(contract.terms.deadline) ?? now,
    deadlineToAcceptAt: parseIsoOrNull(contract.deadlineToAccept),
    onAcceptedCredits: contract.terms.payment.onAccepted,
    onFulfilledCredits: contract.terms.payment.onFulfilled,
    strategy: params.strategy ?? existing?.strategy ?? null,
    projectedNetProfit:
      params.projectedNetProfit ?? existing?.projectedNetProfit ?? null,
    projectedCost: params.projectedCost ?? existing?.projectedCost ?? null,
    notes: params.notes ?? existing?.notes ?? null,
  });

  // Refresh terms.
  for (const term of contract.terms.deliver ?? []) {
    upsertContractTerm({
      contractId: contract.id,
      tradeSymbol: term.tradeSymbol,
      destinationSymbol: term.destinationSymbol,
      unitsRequired: term.unitsRequired,
      unitsFulfilled: term.unitsFulfilled,
    });
  }
}

/**
 * Called after a successful `POST /my/contracts/{id}/deliver` — updates the
 * per-term unitsFulfilled. Does NOT transition the contract to FULFILLED even
 * if all terms are now met — the fulfill call is what does that.
 */
export function recordDelivery(contract: ApiContract): void {
  for (const term of contract.terms.deliver ?? []) {
    upsertContractTerm({
      contractId: contract.id,
      tradeSymbol: term.tradeSymbol,
      destinationSymbol: term.destinationSymbol,
      unitsRequired: term.unitsRequired,
      unitsFulfilled: term.unitsFulfilled,
    });
  }
}

/**
 * Called after a successful `POST /my/contracts/{id}/fulfill`. Marks the
 * contract FULFILLED and stamps `fulfilled_at`.
 */
export function recordFulfill(contract: ApiContract): void {
  const now = Date.now();
  const existing = getContractStateRow(contract.id);

  upsertContractState({
    contractId: contract.id,
    factionSymbol: contract.factionSymbol,
    type: contract.type,
    status: "FULFILLED",
    acceptedAt: existing?.acceptedAt ?? null,
    fulfilledAt: now,
    expiresAt: parseIsoOrNull(contract.terms.deadline) ?? now,
    deadlineToAcceptAt: parseIsoOrNull(contract.deadlineToAccept),
    onAcceptedCredits: contract.terms.payment.onAccepted,
    onFulfilledCredits: contract.terms.payment.onFulfilled,
    strategy: existing?.strategy ?? null,
    projectedNetProfit: existing?.projectedNetProfit ?? null,
    projectedCost: existing?.projectedCost ?? null,
    notes: existing?.notes ?? null,
  });
}

/**
 * Called after a successful `POST /my/ships/{shipSymbol}/negotiate/contract`.
 * Persists the freshly-offered contract as OFFERED. Phase 3 acceptance flow
 * will then evaluate and either ACCEPT or REJECT it on the next tick.
 */
export function recordNegotiation(contract: ApiContract): void {
  reconcileFromServer([contract]);
}

/**
 * Persist a rejection decision so we don't re-evaluate the same contract on
 * every tick. Re-evaluation is triggered by:
 *   - Contract disappearing from server (row cleaned up on next reconcile)
 *   - Manual settings change bumping a version (Phase 3 concern)
 *   - Contract being replaced by a new negotiation (different contractId)
 */
export function recordRejection(params: {
  contract: ApiContract;
  reason: string;
}): void {
  const now = Date.now();
  const existing = getContractStateRow(params.contract.id);

  upsertContractState({
    contractId: params.contract.id,
    factionSymbol: params.contract.factionSymbol,
    type: params.contract.type,
    status: "REJECTED",
    acceptedAt: existing?.acceptedAt ?? null,
    fulfilledAt: null,
    expiresAt: parseIsoOrNull(params.contract.terms.deadline) ?? now,
    deadlineToAcceptAt: parseIsoOrNull(params.contract.deadlineToAccept),
    onAcceptedCredits: params.contract.terms.payment.onAccepted,
    onFulfilledCredits: params.contract.terms.payment.onFulfilled,
    strategy: null,
    projectedNetProfit: existing?.projectedNetProfit ?? null,
    projectedCost: existing?.projectedCost ?? null,
    notes: params.reason,
  });
}

/**
 * Scan for ACCEPTED contracts whose deadline has passed and mark them EXPIRED.
 * Returns the number of rows transitioned. Intended for once-per-tick invocation.
 */
export function markExpiredIfPastDeadline(now: number): number {
  const changed = markContractsExpiredIfPastDeadline(now);
  if (changed > 0) {
    stateLogger.info("Marked contracts EXPIRED past deadline", {
      count: changed,
    });
  }
  return changed;
}

/**
 * Compute outstanding needs from local state. Excludes UPFRONT_ONLY strategy
 * contracts (we're not planning to fulfill those) and terms whose unitsRequired
 * has already been met server-side.
 *
 * NOTE: This is the pure DB view — it does NOT subtract in-flight units.
 * Callers should compose this with `unitsInCargo` and `unitsPlanned` (from
 * the in-memory recomputation) when deciding new purchases. See
 * `getOutstandingNeedsAdjusted` in a future phase.
 */
export function getOutstandingNeeds(): OutstandingNeed[] {
  const rows = getAcceptedContractTermRows().filter(
    ({ contract }) => contract.strategy !== "UPFRONT_ONLY"
  );

  const needs: OutstandingNeed[] = [];
  for (const { contract, term } of rows) {
    const unitsRemaining = Math.max(
      0,
      term.unitsRequired - term.unitsFulfilled
    );
    if (unitsRemaining === 0) continue;

    // Split payout across all terms weighted by unitsRequired. For a
    // single-term contract this equals onFulfilled / unitsRequired.
    const allTerms = getContractTermRows(contract.contractId);
    const totalUnits =
      allTerms.reduce((sum, t) => sum + t.unitsRequired, 0) || 1;
    const pricePerUnit =
      totalUnits > 0 ? contract.onFulfilledCredits / totalUnits : 0;

    needs.push({
      contractId: contract.contractId,
      tradeSymbol: term.tradeSymbol,
      destinationSymbol: term.destinationSymbol,
      unitsRemaining,
      pricePerUnit,
      expiresAt: contract.expiresAt,
    });
  }
  return needs;
}

/**
 * Cap the reservable units for a term at `unitsRequired - unitsFulfilled`.
 * Callers use this to prevent overbuying when planning new trade routes.
 *
 * Full in-flight subtraction (cargo held by fleet + units planned by open
 * tasks) is deferred to Phase 4 when the trade router consumes this API.
 */
export function canReserveUnits(params: {
  contractId: string;
  tradeSymbol: string;
  destinationSymbol: string;
  requested: number;
}): number {
  const { contractId, tradeSymbol, destinationSymbol, requested } = params;
  const term = getContractTermRows(contractId).find(
    (t) =>
      t.tradeSymbol === tradeSymbol &&
      t.destinationSymbol === destinationSymbol
  );
  if (!term) return 0;
  const outstanding = Math.max(0, term.unitsRequired - term.unitsFulfilled);
  return Math.min(requested, outstanding);
}

// ─── Re-exports for consumers ─────────────────────────────────────────────────

export type { ContractStateRow, ContractStatus, ContractStrategy, ContractTermRow };

// ─── Test-only exports ────────────────────────────────────────────────────────

export const __test_only = {
  projectStatus,
  parseIsoOrNull,
};
