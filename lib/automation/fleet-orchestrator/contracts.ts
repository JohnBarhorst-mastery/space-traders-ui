import type { TickContext } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { getAutomatedShips, recordCreditEvent } from "@/lib/db/fleet";
import { safeRevalidateTag } from "@/lib/cache/safe-revalidate-tag";
import {
  markExpiredIfPastDeadline,
  recordAccept as recordAcceptState,
  recordFulfill as recordFulfillState,
  recordRejection as recordRejectionState,
  reconcileFromServer,
} from "@/lib/automation/contract-state";
import { listContractsByStatus } from "@/lib/db/contracts";
import { evaluateContract } from "@/lib/automation/contracts/valuation";

import { markContractSnapshotDirty, getContractSnapshotCache, setContractSnapshotCache } from "@/lib/automation/fleet-orchestrator/state";
import type {
  ContractSnapshot,
  OutstandingContractTerm,
  Ship,
} from "@/lib/automation/fleet-orchestrator/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

/**
 * Returns true when every deliver term on the contract has been fully delivered
 * (unitsFulfilled >= unitsRequired). Contracts with no deliver terms are treated
 * as not-fully-delivered (there is nothing to fulfill through this path).
 */
function contractIsFullyDelivered(
  contract: ContractSnapshot[number]
): boolean {
  const terms = contract.terms.deliver;
  if (!terms || terms.length === 0) return false;
  return terms.every((d) => d.unitsFulfilled >= d.unitsRequired);
}

export function markContractCacheDirty(ctx: TickContext): void {
  markContractSnapshotDirty();
  ctx.onContractStateChanged?.();
}

export async function getContractsSnapshot(ctx: TickContext): Promise<ContractSnapshot> {
  const now = Date.now();
  const cache = getContractSnapshotCache();
  const contractCacheTtlMs = 30 * 60 * 1000; // 30 minutes — not user-tunable
  const isStale = now - cache.fetchedAt >= contractCacheTtlMs;

  if (!cache.dirty && !isStale) {
    return cache.data;
  }

  const client = createApiClient(ctx.token);
  const { data, error } = await client.GET("/my/contracts");

  if (error || !data) {
    throw new Error(
      `Failed to fetch contracts: ${formatApiError(error ?? "unknown error")}`
    );
  }

  setContractSnapshotCache({
    data: data.data,
    fetchedAt: now,
    dirty: false,
  });

  return getContractSnapshotCache().data;
}

export async function getOutstandingContractTermsBySymbol(
  ctx: TickContext
): Promise<Map<string, OutstandingContractTerm[]>> {
  const termsBySymbol = new Map<string, OutstandingContractTerm[]>();
  let contracts: ContractSnapshot;
  try {
    contracts = await getContractsSnapshot(ctx);
  } catch (error) {
    orchestratorLogger.warn("Failed to fetch contracts for assignment guard");
    if (error instanceof Error) {
      orchestratorLogger.warn("Contract snapshot error", {
        message: error.message,
      });
    }
    return termsBySymbol;
  }

  for (const contract of contracts) {
    if (!contract.accepted || contract.fulfilled) continue;

    for (const term of contract.terms.deliver ?? []) {
      const unitsRemaining = Math.max(0, term.unitsRequired - term.unitsFulfilled);
      if (unitsRemaining <= 0) continue;

      const existing = termsBySymbol.get(term.tradeSymbol) ?? [];
      existing.push({
        contractId: contract.id,
        tradeSymbol: term.tradeSymbol,
        destinationWaypoint: term.destinationSymbol,
        unitsRemaining,
      });
      termsBySymbol.set(term.tradeSymbol, existing);
    }
  }

  return termsBySymbol;
}

export async function evaluateContracts(ctx: TickContext, ships: Ship[]): Promise<void> {
  const client = createApiClient(ctx.token);

  let contracts: ContractSnapshot;
  try {
    contracts = await getContractsSnapshot(ctx);
  } catch (error) {
    orchestratorLogger.error("Failed to fetch contracts", {
      message: error instanceof Error ? error.message : String(error),
    });
    return;
  }

  // Sync local `contract_state` rows to the server snapshot every tick that
  // hits contract evaluation. Cheap DB operation, no API cost. This gives
  // Phase 3+ consumers a durable, deadline-aware view without polling.
  try {
    reconcileFromServer(contracts);
    markExpiredIfPastDeadline(Date.now());
  } catch (error) {
    orchestratorLogger.warn("contract_state reconcile failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }

  // Safety net: reap any accepted contracts whose delivery terms are already met
  // but which never got a fulfill call (e.g. process crash between deliver and
  // fulfill, historical deliveries prior to the fulfill-in-loop change, manual
  // deliveries via the UI, etc.). Runs unconditionally — this is a bug fix.
  await sweepFulfillableContracts(ctx, contracts);

  const offeredContracts = contracts.filter((c) => !c.accepted && !c.fulfilled);
  if (offeredContracts.length === 0) return;

  // Phase 3 gate: smart accept requires both master toggle and autoAccept.
  // When either is off we do not auto-accept — users still accept manually via
  // the UI. This replaces the previous mineable-goods-based path entirely
  // (mining was removed July 6; the old `shouldAcceptContract` heuristic no
  // longer models reality).
  if (!shouldRunAutoAccept(ctx)) {
    return;
  }

  const automatedSymbols = new Set(getAutomatedShips());
  const firstAutomatedShip = ships.find((s) => automatedSymbols.has(s.symbol));
  if (!firstAutomatedShip) return;

  const systemSymbol = firstAutomatedShip.nav.systemSymbol;

  // Skip contracts we have locally-recorded REJECTED — avoids re-evaluating
  // the same contract on every tick. Rejected rows are cleared when the
  // server withdraws the offer (see reconcileFromServer's orphan prune).
  const rejectedIds = new Set(
    listContractsByStatus(["REJECTED"]).map((r) => r.contractId)
  );
  const evaluable = filterEvaluableOffered(offeredContracts, rejectedIds);

  for (const contract of evaluable) {

    const decision = evaluateContract(contract, ctx, systemSymbol);

    if (decision.kind === "REJECT") {
      orchestratorLogger.info("Rejected contract", {
        contractId: contract.id,
        reason: decision.reason,
      });
      try {
        recordRejectionState({ contract, reason: decision.reason });
      } catch (err) {
        orchestratorLogger.warn("Failed to persist local reject state", {
          contractId: contract.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      continue;
    }

    const { data: acceptData, error: acceptError } = await client.POST(
      "/my/contracts/{contractId}/accept",
      { params: { path: { contractId: contract.id } } }
    );

    if (acceptError) {
      orchestratorLogger.error("Failed to accept contract", {
        contractId: contract.id,
        message: formatApiError(acceptError),
      });
      continue;
    }

    markContractCacheDirty(ctx);
    const acceptedContract = acceptData?.data.contract ?? contract;
    const agentCreditsAfter = acceptData?.data.agent.credits;

    if (decision.kind === "ACCEPT_FOR_FULFILL") {
      orchestratorLogger.info("Accepted contract (FULFILL)", {
        contractId: contract.id,
        projectedNetProfit: decision.projectedNetProfit,
        projectedCost: decision.projectedCost,
        onAcceptedCredits: contract.terms.payment.onAccepted,
      });
      try {
        recordAcceptState({
          contract: acceptedContract,
          strategy: "FULFILL",
          projectedNetProfit: decision.projectedNetProfit,
          projectedCost: decision.projectedCost,
        });
      } catch (err) {
        orchestratorLogger.warn("Failed to persist local accept state", {
          contractId: contract.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } else {
      // ACCEPT_UPFRONT_ONLY — take upfront, let expire, no delivery attempt.
      orchestratorLogger.info("Accepted contract (UPFRONT_ONLY)", {
        contractId: contract.id,
        onAcceptedCredits: decision.onAcceptedCredits,
        expiresAt: new Date(decision.expiresAt).toISOString(),
      });
      try {
        recordAcceptState({
          contract: acceptedContract,
          strategy: "UPFRONT_ONLY",
          projectedNetProfit: decision.onAcceptedCredits,
          projectedCost: 0,
        });
      } catch (err) {
        orchestratorLogger.warn("Failed to persist local accept state", {
          contractId: contract.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Observability: log the onAccepted upfront credit event. We use the
    // "CONTRACT" sentinel for shipSymbol since no specific ship is
    // attributable to a contract accept.
    if (typeof agentCreditsAfter === "number") {
      try {
        recordCreditEvent({
          resetDate: ctx.resetDate.toISOString(),
          shipSymbol: "CONTRACT",
          eventType: "CONTRACT",
          creditDelta: contract.terms.payment.onAccepted,
          creditsAfter: agentCreditsAfter,
        });
      } catch (err) {
        orchestratorLogger.warn("Failed to record contract accept credit event", {
          contractId: contract.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

/**
 * Finds accepted-but-not-fulfilled contracts whose deliver terms are all satisfied
 * and POSTs /my/contracts/{id}/fulfill for each. Safe to call repeatedly; the
 * server rejects re-fulfillment with an error which we log at warn.
 *
 * This exists because deliveries and fulfillment are separate API calls; this
 * function catches any drift between them (e.g. a crash between the two, or
 * historical deliveries made before auto-fulfill was wired into the loop).
 */
export async function sweepFulfillableContracts(
  ctx: TickContext,
  contracts: ContractSnapshot
): Promise<void> {
  const fulfillable = contracts.filter(
    (c) => c.accepted && !c.fulfilled && contractIsFullyDelivered(c)
  );
  if (fulfillable.length === 0) return;

  const client = createApiClient(ctx.token);

  for (const contract of fulfillable) {
    const { data, error } = await client.POST(
      "/my/contracts/{contractId}/fulfill",
      { params: { path: { contractId: contract.id } } }
    );

    if (error) {
      orchestratorLogger.warn("Sweep fulfill failed", {
        contractId: contract.id,
        message: formatApiError(error),
      });
      continue;
    }

    const onFulfilledCredits =
      data?.data.contract.terms.payment.onFulfilled ?? 0;
    orchestratorLogger.info("Sweep fulfilled contract", {
      contractId: contract.id,
      onFulfilledCredits,
    });

    // Mirror to local state so downstream consumers see FULFILLED immediately.
    if (data?.data.contract) {
      try {
        recordFulfillState(data.data.contract);
      } catch (err) {
        orchestratorLogger.warn("Failed to persist local fulfill state (sweep)", {
          contractId: contract.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    markContractCacheDirty(ctx);
    safeRevalidateTag("my-contracts");
    safeRevalidateTag("my-agent");
  }
}

/**
 * Whether the smart-accept path should run this tick. Pure gate check
 * (extracted for direct unit testing).
 */
function shouldRunAutoAccept(ctx: TickContext): boolean {
  return Boolean(
    ctx.settings.contracts.enabled && ctx.settings.contracts.autoAccept
  );
}

/**
 * Given the current offered-contracts snapshot and the set of contract ids
 * we've already locally rejected, return the subset worth evaluating this
 * tick. Extracted for direct unit testing.
 */
function filterEvaluableOffered(
  offered: ContractSnapshot,
  rejectedIds: Set<string>
): ContractSnapshot {
  return offered.filter((c) => !rejectedIds.has(c.id));
}

export const __test_only = {
  contractIsFullyDelivered,
  findFulfillableContracts: (contracts: ContractSnapshot): ContractSnapshot =>
    contracts.filter(
      (c) => c.accepted && !c.fulfilled && contractIsFullyDelivered(c)
    ),
  shouldRunAutoAccept,
  filterEvaluableOffered,
};
