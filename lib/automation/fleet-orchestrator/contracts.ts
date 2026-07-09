import type { TickContext } from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { createAutomationLogger } from "@/lib/automation/logger";
import { createApiClient } from "@/lib/api/client";
import { getMutatingApiClient } from "@/lib/automation/tick-context";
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
import {
  deleteContractIntent,
  listContractIntents,
  upsertContractIntent,
} from "@/lib/db/contract-intents";
import { evaluateContract } from "@/lib/automation/contracts/valuation";

import {
  markContractSnapshotDirty,
  getContractSnapshotCache,
  setContractSnapshotCache,
} from "@/lib/automation/fleet-orchestrator/state";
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

/**
 * Cached contract snapshot fetch. GET is allowed in Plan phases because it
 * doesn't mutate server state — the cache prevents repeated fetches.
 */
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

// ─── Plan phase: planContractOps ──────────────────────────────────────────────

/**
 * Plan phase: read the contract snapshot, decide what to accept / reject /
 * fulfill, and write intent rows to `contract_intents` for the Execute phase
 * to POST.
 *
 * Pure planning — no API mutations. Reconciliation and rejection persistence
 * are DB writes only (allowed in Plan). Actual accept/fulfill POSTs happen in
 * `executeContractOps` on the same tick.
 */
export async function planContractOps(
  ctx: TickContext,
  ships: Ship[]
): Promise<void> {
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
  // hits contract evaluation. Cheap DB operation, no API cost.
  try {
    reconcileFromServer(contracts);
    markExpiredIfPastDeadline(Date.now());
  } catch (error) {
    orchestratorLogger.warn("contract_state reconcile failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }

  // Queue fulfill intents for accepted-but-not-fulfilled contracts whose
  // deliver terms are already met (e.g. process crash between deliver and
  // fulfill, or manual UI deliveries).
  for (const contract of contracts) {
    if (contract.accepted && !contract.fulfilled && contractIsFullyDelivered(contract)) {
      upsertContractIntent({
        contractId: contract.id,
        action: "FULFILL",
      });
    }
  }

  const offeredContracts = contracts.filter((c) => !c.accepted && !c.fulfilled);
  if (offeredContracts.length === 0) return;

  // Phase 3 gate: smart accept requires both master toggle and autoAccept.
  if (!shouldRunAutoAccept(ctx)) {
    return;
  }

  const automatedSymbols = new Set(getAutomatedShips());
  const firstAutomatedShip = ships.find((s) => automatedSymbols.has(s.symbol));
  if (!firstAutomatedShip) return;

  const systemSymbol = firstAutomatedShip.nav.systemSymbol;

  // Skip contracts we have locally-recorded REJECTED — avoids re-evaluating
  // the same contract on every tick.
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

    if (decision.kind === "ACCEPT_FOR_FULFILL") {
      upsertContractIntent({
        contractId: contract.id,
        action: "ACCEPT",
        strategy: "FULFILL",
        projectedNetProfit: decision.projectedNetProfit,
        projectedCost: decision.projectedCost,
      });
    } else {
      // ACCEPT_UPFRONT_ONLY — take upfront, let expire, no delivery attempt.
      upsertContractIntent({
        contractId: contract.id,
        action: "ACCEPT",
        strategy: "UPFRONT_ONLY",
        projectedNetProfit: decision.onAcceptedCredits,
        projectedCost: 0,
        onAcceptedCredits: decision.onAcceptedCredits,
        expiresAt: decision.expiresAt,
      });
    }
  }
}

// ─── Execute phase: executeContractOps ───────────────────────────────────────

/**
 * Execute phase: read pending contract intents written by `planContractOps`,
 * perform accept/fulfill POSTs, persist outcomes, and clear intents.
 *
 * On success: DELETE the intent row.
 * On failure: LOG and leave the row for retry on the next tick.
 */
export async function executeContractOps(ctx: ExecuteContext): Promise<void> {
  const intents = listContractIntents();
  if (intents.length === 0) return;

  const client = getMutatingApiClient(ctx);
  const contracts = await getContractsSnapshot(ctx);
  const contractsById = new Map(contracts.map((c) => [c.id, c]));

  for (const intent of intents) {
    const contract = contractsById.get(intent.contractId);
    if (!contract) {
      // Contract disappeared from snapshot (may have been withdrawn or cache
      // is stale). Drop the intent — we'll re-plan on the next tick.
      deleteContractIntent(intent.contractId);
      continue;
    }

    if (intent.action === "ACCEPT") {
      await executeAccept(ctx, client, contract, intent);
    } else {
      await executeFulfill(ctx, client, contract);
    }
  }
}

async function executeAccept(
  ctx: ExecuteContext,
  client: ReturnType<typeof createApiClient>,
  contract: ContractSnapshot[number],
  intent: import("@/lib/db/contract-intents").ContractIntent
): Promise<void> {
  const { data: acceptData, error: acceptError } = await client.POST(
    "/my/contracts/{contractId}/accept",
    { params: { path: { contractId: contract.id } } }
  );

  if (acceptError) {
    orchestratorLogger.error("Failed to accept contract", {
      contractId: contract.id,
      message: formatApiError(acceptError),
    });
    return;
  }

  markContractCacheDirty(ctx);
  const acceptedContract = acceptData?.data.contract ?? contract;
  const agentCreditsAfter = acceptData?.data.agent.credits;

  const strategy = intent.strategy ?? "FULFILL";

  if (strategy === "FULFILL") {
    orchestratorLogger.info("Accepted contract (FULFILL)", {
      contractId: contract.id,
      projectedNetProfit: intent.projectedNetProfit,
      projectedCost: intent.projectedCost,
      onAcceptedCredits: contract.terms.payment.onAccepted,
    });
    try {
      recordAcceptState({
        contract: acceptedContract,
        strategy: "FULFILL",
        projectedNetProfit: intent.projectedNetProfit ?? 0,
        projectedCost: intent.projectedCost ?? 0,
      });
    } catch (err) {
      orchestratorLogger.warn("Failed to persist local accept state", {
        contractId: contract.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    orchestratorLogger.info("Accepted contract (UPFRONT_ONLY)", {
      contractId: contract.id,
      onAcceptedCredits: intent.onAcceptedCredits,
      expiresAt: intent.expiresAt
        ? new Date(intent.expiresAt).toISOString()
        : undefined,
    });
    try {
      recordAcceptState({
        contract: acceptedContract,
        strategy: "UPFRONT_ONLY",
        projectedNetProfit: intent.projectedNetProfit ?? 0,
        projectedCost: intent.projectedCost ?? 0,
      });
    } catch (err) {
      orchestratorLogger.warn("Failed to persist local accept state", {
        contractId: contract.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Observability: log the onAccepted upfront credit event.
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

  deleteContractIntent(intent.contractId);
}

async function executeFulfill(
  ctx: ExecuteContext,
  client: ReturnType<typeof createApiClient>,
  contract: ContractSnapshot[number]
): Promise<void> {
  const { data, error } = await client.POST(
    "/my/contracts/{contractId}/fulfill",
    { params: { path: { contractId: contract.id } } }
  );

  if (error) {
    orchestratorLogger.warn("Sweep fulfill failed", {
      contractId: contract.id,
      message: formatApiError(error),
    });
    return;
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

  deleteContractIntent(contract.id);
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
