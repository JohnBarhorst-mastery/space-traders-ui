import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";

import type { Ship } from "../types";

export type OutstandingContractDemand = {
  contractId: string;
  tradeSymbol: string;
  unitsRemaining: number;
};

export async function getOutstandingContractDemandByDestinationWaypoint(params: {
  client: ReturnType<typeof createApiClient>;
  destinationWaypoint: string;
}): Promise<{ demandBySymbol: Map<string, OutstandingContractDemand[]>; error?: string }> {
  const { client, destinationWaypoint } = params;
  const demandBySymbol = new Map<string, OutstandingContractDemand[]>();

  const { data, error } = await client.GET("/my/contracts");
  if (error || !data) {
    return { demandBySymbol, error: formatApiError(error) };
  }

  for (const contract of data.data) {
    if (!contract.accepted || contract.fulfilled) continue;

    for (const term of contract.terms.deliver ?? []) {
      if (term.destinationSymbol !== destinationWaypoint) continue;

      const unitsRemaining = Math.max(0, term.unitsRequired - term.unitsFulfilled);
      if (unitsRemaining <= 0) continue;

      const existing = demandBySymbol.get(term.tradeSymbol) ?? [];
      existing.push({
        contractId: contract.id,
        tradeSymbol: term.tradeSymbol,
        unitsRemaining,
      });
      demandBySymbol.set(term.tradeSymbol, existing);
    }
  }

  return { demandBySymbol };
}

export function toTeamPolicyContractTermMap(
  demandBySymbol: Map<string, OutstandingContractDemand[]>
): Map<string, unknown[]> {
  const bySymbol = new Map<string, unknown[]>();
  for (const [symbol, terms] of demandBySymbol.entries()) {
    bySymbol.set(symbol, terms);
  }
  return bySymbol;
}

export function pickDeliverableCargo(params: {
  inventory: Ship["cargo"]["inventory"];
  demandBySymbol: Map<string, OutstandingContractDemand[]>;
}): { contractId: string; tradeSymbol: string; units: number } | null {
  const { inventory, demandBySymbol } = params;

  for (const item of inventory) {
    if (item.symbol === "FUEL" || item.units <= 0) continue;

    const terms = demandBySymbol.get(item.symbol);
    if (!terms || terms.length === 0) continue;

    const term = terms[0];
    if (!term) continue;

    return {
      contractId: term.contractId,
      tradeSymbol: term.tradeSymbol,
      units: Math.min(item.units, term.unitsRemaining),
    };
  }

  return null;
}
