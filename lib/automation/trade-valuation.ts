import "server-only";

import type { components } from "@/lib/api/types";
import { MINEABLE_GOODS, DEPOSIT_TRAIT_MAP } from "@/lib/mining-utils";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";

type Waypoint = components["schemas"]["Waypoint"];

export interface GoodValuation {
  tradeSymbol: string;
  /** Best sell price found in any post-reset market snapshot in the system. */
  bestSellPrice: number;
  bestMarketWaypoint: string;
  /**
   * Rough estimate. Does not need to be precise — used for ranking only.
   * Formula: bestSellPrice * rarityMultiplier
   * rarityMultiplier: COMMON_METAL_DEPOSITS=1, PRECIOUS_METAL_DEPOSITS=1.5,
   *   RARE_METAL_DEPOSITS=2, MINERAL_DEPOSITS=1, ICE_CRYSTALS=0.8 (from DEPOSIT_TRAIT_MAP keys)
   */
  estimatedCreditsPerHour: number;
}

const RARITY_MULTIPLIERS: Record<string, number> = {
  COMMON_METAL_DEPOSITS: 1,
  PRECIOUS_METAL_DEPOSITS: 1.5,
  RARE_METAL_DEPOSITS: 2,
  MINERAL_DEPOSITS: 1,
  ICE_CRYSTALS: 0.8,
};

/**
 * Private helper: find the best sell price in the system for a given trade symbol.
 * Accepts waypoints directly (no Ship object needed).
 * Returns null if no valid sell market found.
 */
function getBestSellPriceInSystem(
  tradeSymbol: string,
  waypoints: Waypoint[],
  resetDate: Date
): { waypointSymbol: string; sellPrice: number } | null {
  let best: { waypointSymbol: string; sellPrice: number } | null = null;

  for (const waypoint of waypoints) {
    const hasMarketplace = waypoint.traits.some(
      (t) => t.symbol === "MARKETPLACE"
    );
    if (!hasMarketplace) continue;

    const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
    if (!snapshot?.tradeGoods) continue;

    const tradeGood = snapshot.tradeGoods.find(
      (g) =>
        g.symbol === tradeSymbol &&
        (g.type === "IMPORT" || g.type === "EXCHANGE")
    );
    if (!tradeGood) continue;

    if (!best || tradeGood.sellPrice > best.sellPrice) {
      best = {
        waypointSymbol: waypoint.symbol,
        sellPrice: tradeGood.sellPrice,
      };
    }
  }

  return best;
}

/**
 * Rank all MINEABLE_GOODS by estimated sell value for a given system.
 * Uses only SQLite market snapshots — no live API calls.
 *
 * Returns descending by estimatedCreditsPerHour.
 * Goods with no known sell market are excluded from results.
 */
export function rankMinableGoods(
  systemSymbol: string,
  resetDate: Date
): GoodValuation[] {
  const waypoints = getCachedSystemWaypoints(systemSymbol, resetDate);
  if (!waypoints) return [];

  const valuations: GoodValuation[] = [];

  for (const tradeSymbol of MINEABLE_GOODS) {
    const result = getBestSellPriceInSystem(tradeSymbol, waypoints, resetDate);
    if (!result) continue;

    const depositTrait = DEPOSIT_TRAIT_MAP[tradeSymbol];
    const rarityMultiplier =
      (depositTrait ? RARITY_MULTIPLIERS[depositTrait] : undefined) ?? 1;

    valuations.push({
      tradeSymbol,
      bestSellPrice: result.sellPrice,
      bestMarketWaypoint: result.waypointSymbol,
      estimatedCreditsPerHour: result.sellPrice * rarityMultiplier,
    });
  }

  return valuations.sort(
    (a, b) => b.estimatedCreditsPerHour - a.estimatedCreditsPerHour
  );
}

/**
 * Returns true if accepting the contract is worth more than free-market selling
 * of the required goods, multiplied by `profitMultiplier`.
 *
 * Compares: contract.terms.payment.onFulfilled
 * vs: sum of (requiredUnits * bestSellPrice * profitMultiplier) for each term
 *
 * A `profitMultiplier` of 1.0 accepts contracts that break even with
 * free-market value; 1.2 requires a 20% premium over free-market.
 *
 * Returns false if any required good has no known sell market (can't evaluate).
 * Returns false if contract is already accepted or fulfilled.
 */
export function shouldAcceptContract(
  contract: components["schemas"]["Contract"],
  goodValuations: GoodValuation[],
  profitMultiplier = 1.0
): boolean {
  // Already accepted or fulfilled — no action needed
  if (contract.accepted || contract.fulfilled) return false;

  const deliverTerms = contract.terms.deliver ?? [];
  if (deliverTerms.length === 0) return false;

  const valuationMap = new Map<string, number>(
    goodValuations.map((v) => [v.tradeSymbol, v.bestSellPrice])
  );

  let freeMarketValue = 0;
  for (const term of deliverTerms) {
    const sellPrice = valuationMap.get(term.tradeSymbol);
    if (sellPrice === undefined) {
      // Can't evaluate — no known sell market for this required good
      return false;
    }
    freeMarketValue += term.unitsRequired * sellPrice;
  }

  return contract.terms.payment.onFulfilled >= freeMarketValue * profitMultiplier;
}
