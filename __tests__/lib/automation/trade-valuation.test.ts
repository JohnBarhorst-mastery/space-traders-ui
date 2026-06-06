import { describe, it, expect } from "vitest";
import { shouldAcceptContract } from "@/lib/automation/trade-valuation";
import type { components } from "@/lib/api/types";
import type { GoodValuation } from "@/lib/automation/trade-valuation";

type Contract = components["schemas"]["Contract"];

// ─── Minimal fixtures ─────────────────────────────────────────────────────────

function makeContract(overrides: {
  accepted?: boolean;
  fulfilled?: boolean;
  onFulfilled: number;
  deliverTerms?: { tradeSymbol: string; unitsRequired: number; unitsFulfilled?: number; destinationSymbol?: string }[];
}): Contract {
  return {
    id: "contract-1",
    factionSymbol: "COSMIC",
    type: "PROCUREMENT",
    terms: {
      deadline: new Date(Date.now() + 86400000).toISOString(),
      payment: { onAccepted: 0, onFulfilled: overrides.onFulfilled },
      deliver: (overrides.deliverTerms ?? []).map((t) => ({
        tradeSymbol: t.tradeSymbol,
        destinationSymbol: t.destinationSymbol ?? "X1-TEST-A1",
        unitsRequired: t.unitsRequired,
        unitsFulfilled: t.unitsFulfilled ?? 0,
      })),
    },
    accepted: overrides.accepted ?? false,
    fulfilled: overrides.fulfilled ?? false,
    expiration: new Date(Date.now() + 86400000).toISOString(),
    deadlineToAccept: new Date(Date.now() + 86400000).toISOString(),
  } as Contract;
}

function makeValuations(items: { tradeSymbol: string; bestSellPrice: number }[]): GoodValuation[] {
  return items.map((item) => ({
    tradeSymbol: item.tradeSymbol,
    bestSellPrice: item.bestSellPrice,
    bestMarketWaypoint: "X1-TEST-A1",
    estimatedCreditsPerHour: item.bestSellPrice,
  }));
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("shouldAcceptContract", () => {
  it("returns true when contract payout exceeds free-market value", () => {
    // 100 units × 10cr/unit = 1000cr free market; contract pays 2000cr
    const contract = makeContract({
      onFulfilled: 2000,
      deliverTerms: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100 }],
    });
    const valuations = makeValuations([{ tradeSymbol: "IRON_ORE", bestSellPrice: 10 }]);
    expect(shouldAcceptContract(contract, valuations)).toBe(true);
  });

  it("returns false when free-market value exceeds contract payout", () => {
    // 100 units × 50cr = 5000cr free market; contract pays only 3000cr
    const contract = makeContract({
      onFulfilled: 3000,
      deliverTerms: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100 }],
    });
    const valuations = makeValuations([{ tradeSymbol: "IRON_ORE", bestSellPrice: 50 }]);
    expect(shouldAcceptContract(contract, valuations)).toBe(false);
  });

  it("returns false when contract is already accepted", () => {
    const contract = makeContract({
      accepted: true,
      onFulfilled: 9999,
      deliverTerms: [{ tradeSymbol: "IRON_ORE", unitsRequired: 10 }],
    });
    const valuations = makeValuations([{ tradeSymbol: "IRON_ORE", bestSellPrice: 1 }]);
    expect(shouldAcceptContract(contract, valuations)).toBe(false);
  });

  it("returns false when contract is already fulfilled", () => {
    const contract = makeContract({
      fulfilled: true,
      onFulfilled: 9999,
      deliverTerms: [{ tradeSymbol: "IRON_ORE", unitsRequired: 10 }],
    });
    const valuations = makeValuations([{ tradeSymbol: "IRON_ORE", bestSellPrice: 1 }]);
    expect(shouldAcceptContract(contract, valuations)).toBe(false);
  });

  it("returns false when no deliver terms exist", () => {
    const contract = makeContract({ onFulfilled: 9999, deliverTerms: [] });
    const valuations = makeValuations([{ tradeSymbol: "IRON_ORE", bestSellPrice: 1 }]);
    expect(shouldAcceptContract(contract, valuations)).toBe(false);
  });

  it("returns false when a required good has no known sell market", () => {
    // Contract requires PRECIOUS_STONES but we have no valuation for it
    const contract = makeContract({
      onFulfilled: 9999,
      deliverTerms: [{ tradeSymbol: "PRECIOUS_STONES", unitsRequired: 10 }],
    });
    const valuations = makeValuations([{ tradeSymbol: "IRON_ORE", bestSellPrice: 50 }]);
    expect(shouldAcceptContract(contract, valuations)).toBe(false);
  });

  it("handles multi-term contracts correctly", () => {
    // 50 × 10 + 50 × 20 = 1500 free market; contract pays 2000 → accept
    const contract = makeContract({
      onFulfilled: 2000,
      deliverTerms: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 50 },
        { tradeSymbol: "COPPER_ORE", unitsRequired: 50 },
      ],
    });
    const valuations = makeValuations([
      { tradeSymbol: "IRON_ORE", bestSellPrice: 10 },
      { tradeSymbol: "COPPER_ORE", bestSellPrice: 20 },
    ]);
    expect(shouldAcceptContract(contract, valuations)).toBe(true);
  });

  it("multi-term contract not worth it when sum exceeds payout", () => {
    // 50 × 100 + 50 × 100 = 10000 free market; contract pays only 5000 → reject
    const contract = makeContract({
      onFulfilled: 5000,
      deliverTerms: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 50 },
        { tradeSymbol: "COPPER_ORE", unitsRequired: 50 },
      ],
    });
    const valuations = makeValuations([
      { tradeSymbol: "IRON_ORE", bestSellPrice: 100 },
      { tradeSymbol: "COPPER_ORE", bestSellPrice: 100 },
    ]);
    expect(shouldAcceptContract(contract, valuations)).toBe(false);
  });
});
