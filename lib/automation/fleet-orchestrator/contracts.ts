import type { TickContext } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { rankMinableGoods, shouldAcceptContract } from "@/lib/automation/trade-valuation";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { getAutomatedShips } from "@/lib/db/fleet";

import { markContractSnapshotDirty, getContractSnapshotCache, setContractSnapshotCache } from "@/lib/automation/fleet-orchestrator/state";
import type {
  ContractSnapshot,
  OutstandingContractTerm,
  Ship,
} from "@/lib/automation/fleet-orchestrator/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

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

  const offeredContracts = contracts.filter((c) => !c.accepted && !c.fulfilled);
  if (offeredContracts.length === 0) return;

  const automatedSymbols = new Set(getAutomatedShips());
  const firstAutomatedShip = ships.find((s) => automatedSymbols.has(s.symbol));
  if (!firstAutomatedShip) return;

  const systemSymbol = firstAutomatedShip.nav.systemSymbol;
  const valuations = rankMinableGoods(systemSymbol, ctx.resetDate);
  if (valuations.length === 0) return;

  for (const contract of offeredContracts) {
    if (!shouldAcceptContract(contract, valuations, ctx.settings.credits.contractProfitMultiplier)) continue;

    const { error: acceptError } = await client.POST(
      "/my/contracts/{contractId}/accept",
      { params: { path: { contractId: contract.id } } }
    );

    if (acceptError) {
      orchestratorLogger.error("Failed to accept contract", {
        contractId: contract.id,
        message: formatApiError(acceptError),
      });
    } else {
      markContractCacheDirty(ctx);
      orchestratorLogger.info("Accepted contract", {
        contractId: contract.id,
      });
    }
  }
}
