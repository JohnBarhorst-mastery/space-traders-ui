import { beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "@/lib/api/types";

// Mock the acquisition helper so valuation tests are pure — no DB/market I/O.
vi.mock("@/lib/automation/contracts/acquisition", () => ({
  findCheapestAcquisitionInReach: vi.fn(),
}));

import { evaluateContract } from "@/lib/automation/contracts/valuation";
import type { AcceptDecision } from "@/lib/automation/contracts/valuation";
import { findCheapestAcquisitionInReach } from "@/lib/automation/contracts/acquisition";
import type { ContractsSettings } from "@/lib/settings/sections/contracts";
import type { AutomationSettings } from "@/lib/settings/types";
import type { TickContext } from "@/lib/automation/types";

const mockedFind = vi.mocked(findCheapestAcquisitionInReach);

const resetDate = new Date("2026-07-07T00:00:00.000Z");

type Contract = components["schemas"]["Contract"];

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function isoIn(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3_600_000).toISOString();
}

function makeContract(overrides: {
  id?: string;
  onAccepted?: number;
  onFulfilled?: number;
  deadlineHours?: number;
  deliver?: Array<{
    tradeSymbol: string;
    destinationSymbol?: string;
    unitsRequired: number;
    unitsFulfilled?: number;
  }>;
}): Contract {
  return {
    id: overrides.id ?? "CONTRACT-1",
    factionSymbol: "COSMIC",
    type: "PROCUREMENT",
    accepted: false,
    fulfilled: false,
    expiration: isoIn(overrides.deadlineHours ?? 48),
    deadlineToAccept: isoIn(12),
    terms: {
      deadline: isoIn(overrides.deadlineHours ?? 48),
      payment: {
        onAccepted: overrides.onAccepted ?? 5_000,
        onFulfilled: overrides.onFulfilled ?? 100_000,
      },
      deliver: (overrides.deliver ?? [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100 },
      ]).map((d) => ({
        tradeSymbol: d.tradeSymbol,
        destinationSymbol: d.destinationSymbol ?? "X1-TEST-DEST",
        unitsRequired: d.unitsRequired,
        unitsFulfilled: d.unitsFulfilled ?? 0,
      })),
    },
  } as Contract;
}

function makeCtx(
  contractsOverrides: Partial<ContractsSettings> = {}
): TickContext {
  const contracts: ContractsSettings = {
    enabled: true,
    autoAccept: true,
    autoNegotiate: true,
    autoBuyToFulfill: true,
    minMargin: 0.15,
    minHoursBeforeDeadline: 12,
    includeFuelCostInMargin: true,
    upfrontOnlyStrategy: false,
    upfrontOnlyMinCredits: 20_000,
    upfrontOnlyMaxDeadlineHours: 24,
    ...contractsOverrides,
  };
  return {
    token: "test-token",
    resetDate,
    settings: { contracts } as unknown as AutomationSettings,
  } as TickContext;
}

function makePlan(overrides: {
  tradeSymbol: string;
  unitPurchasePrice: number;
  fuelCost?: number;
  destination?: string;
}) {
  return {
    tradeSymbol: overrides.tradeSymbol,
    sourceWaypoint: "X1-TEST-SRC",
    destinationWaypoint: overrides.destination ?? "X1-TEST-DEST",
    unitPurchasePrice: overrides.unitPurchasePrice,
    tradeVolume: 60,
    fuelCost: overrides.fuelCost ?? 0,
    refuelStopWaypoint: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── Rejection paths ──────────────────────────────────────────────────────────

describe("evaluateContract — REJECT", () => {
  it("rejects when contract has no deliver terms", () => {
    const contract = makeContract({ deliver: [] });
    const result = evaluateContract(contract, makeCtx(), "X1-TEST");
    expect(result.kind).toBe("REJECT");
    if (result.kind === "REJECT") {
      expect(result.reason).toMatch(/no deliver terms/i);
    }
  });

  it("rejects when no acquisition path exists and upfront-only is off", () => {
    mockedFind.mockReturnValue(null);
    const contract = makeContract({
      deliver: [
        { tradeSymbol: "PRECIOUS_STONES", unitsRequired: 50 },
      ],
    });
    const result = evaluateContract(contract, makeCtx(), "X1-TEST");
    expect(result.kind).toBe("REJECT");
    if (result.kind === "REJECT") {
      expect(result.reason).toMatch(/no known acquisition path/i);
      expect(result.reason).toContain("PRECIOUS_STONES");
    }
  });

  it("rejects when deadline is closer than minHoursBeforeDeadline", () => {
    // Cheap-good, high-payout — would otherwise be highly profitable.
    mockedFind.mockReturnValue(
      makePlan({ tradeSymbol: "IRON_ORE", unitPurchasePrice: 1, fuelCost: 0 })
    );
    const contract = makeContract({
      onFulfilled: 100_000,
      deadlineHours: 6, // < minHoursBeforeDeadline (12)
    });
    const result = evaluateContract(contract, makeCtx(), "X1-TEST");
    expect(result.kind).toBe("REJECT");
    if (result.kind === "REJECT") {
      expect(result.reason).toMatch(/insufficient time/i);
    }
  });

  it("rejects on negative net profit (cost > payment)", () => {
    // 100 units × 5_000 credits/unit = 500_000 cost. Payment total = 55_000.
    mockedFind.mockReturnValue(
      makePlan({
        tradeSymbol: "IRON_ORE",
        unitPurchasePrice: 5_000,
        fuelCost: 0,
      })
    );
    const contract = makeContract({
      onAccepted: 5_000,
      onFulfilled: 50_000,
      deliver: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100 }],
    });
    const result = evaluateContract(contract, makeCtx(), "X1-TEST");
    expect(result.kind).toBe("REJECT");
    if (result.kind === "REJECT") {
      expect(result.reason).toMatch(/negative net profit/i);
    }
  });

  it("rejects when margin is below minMargin", () => {
    // Payment total = 100_000. Cost = 89_000 (100 units × 890).
    // Net = 11_000; margin = 0.11 → below default 0.15.
    mockedFind.mockReturnValue(
      makePlan({ tradeSymbol: "IRON_ORE", unitPurchasePrice: 890, fuelCost: 0 })
    );
    const contract = makeContract({
      onAccepted: 10_000,
      onFulfilled: 90_000,
      deliver: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100 }],
    });
    const result = evaluateContract(contract, makeCtx(), "X1-TEST");
    expect(result.kind).toBe("REJECT");
    if (result.kind === "REJECT") {
      expect(result.reason).toMatch(/margin below threshold/i);
    }
  });
});

// ─── ACCEPT_FOR_FULFILL ───────────────────────────────────────────────────────

describe("evaluateContract — ACCEPT_FOR_FULFILL", () => {
  it("accepts a profitable single-term contract with correct projections", () => {
    // Cost: 100 units × 500 = 50_000. Fuel: 100. TotalCost: 50_100.
    // Payment: 10_000 + 90_000 = 100_000. Net: 49_900. Margin: 0.499.
    mockedFind.mockReturnValue(
      makePlan({ tradeSymbol: "IRON_ORE", unitPurchasePrice: 500, fuelCost: 100 })
    );
    const contract = makeContract({
      onAccepted: 10_000,
      onFulfilled: 90_000,
      deliver: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100 }],
    });
    const result: AcceptDecision = evaluateContract(contract, makeCtx(), "X1-TEST");
    expect(result.kind).toBe("ACCEPT_FOR_FULFILL");
    if (result.kind === "ACCEPT_FOR_FULFILL") {
      expect(result.projectedNetProfit).toBe(49_900);
      expect(result.projectedCost).toBe(50_100);
      expect(result.acquisitionPlans).toHaveLength(1);
    }
  });

  it("aggregates cost across multi-term contracts", () => {
    // Term 1: 50 units × 200 = 10_000. Term 2: 30 units × 100 = 3_000.
    // Total acquire cost: 13_000. Fuel: 50 + 20 = 70.
    // Total cost: 13_070. Payment: 20_000 + 80_000 = 100_000. Net: 86_930.
    mockedFind.mockImplementation((tradeSymbol) => {
      if (tradeSymbol === "IRON_ORE") {
        return makePlan({ tradeSymbol, unitPurchasePrice: 200, fuelCost: 50 });
      }
      if (tradeSymbol === "COPPER_ORE") {
        return makePlan({ tradeSymbol, unitPurchasePrice: 100, fuelCost: 20 });
      }
      return null;
    });
    const contract = makeContract({
      onAccepted: 20_000,
      onFulfilled: 80_000,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 50 },
        { tradeSymbol: "COPPER_ORE", unitsRequired: 30 },
      ],
    });
    const result = evaluateContract(contract, makeCtx(), "X1-TEST");
    expect(result.kind).toBe("ACCEPT_FOR_FULFILL");
    if (result.kind === "ACCEPT_FOR_FULFILL") {
      expect(result.projectedCost).toBe(13_070);
      expect(result.projectedNetProfit).toBe(86_930);
      expect(result.acquisitionPlans).toHaveLength(2);
    }
  });

  it("excludes fuel cost from margin when includeFuelCostInMargin is false", () => {
    // With fuel excluded: cost = 100 × 500 = 50_000. Net = 50_000. Margin = 0.5.
    // With fuel included at 20_000, net would be 30_000; margin 0.3 (still passes).
    // We prove the exclusion by checking projectedCost equals acquire-only.
    mockedFind.mockReturnValue(
      makePlan({ tradeSymbol: "IRON_ORE", unitPurchasePrice: 500, fuelCost: 20_000 })
    );
    const contract = makeContract({
      onAccepted: 10_000,
      onFulfilled: 90_000,
      deliver: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100 }],
    });
    const result = evaluateContract(
      contract,
      makeCtx({ includeFuelCostInMargin: false }),
      "X1-TEST"
    );
    expect(result.kind).toBe("ACCEPT_FOR_FULFILL");
    if (result.kind === "ACCEPT_FOR_FULFILL") {
      expect(result.projectedCost).toBe(50_000);
      expect(result.projectedNetProfit).toBe(50_000);
    }
  });
});

// ─── ACCEPT_UPFRONT_ONLY ──────────────────────────────────────────────────────

describe("evaluateContract — ACCEPT_UPFRONT_ONLY", () => {
  it("accepts upfront-only when strategy enabled, upfront big, deadline soon", () => {
    mockedFind.mockReturnValue(null); // no acquisition path
    const contract = makeContract({
      onAccepted: 25_000,
      onFulfilled: 90_000,
      deadlineHours: 18, // within 24h upfrontOnlyMaxDeadlineHours
    });
    const result = evaluateContract(
      contract,
      makeCtx({ upfrontOnlyStrategy: true }),
      "X1-TEST"
    );
    expect(result.kind).toBe("ACCEPT_UPFRONT_ONLY");
    if (result.kind === "ACCEPT_UPFRONT_ONLY") {
      expect(result.onAcceptedCredits).toBe(25_000);
      expect(result.expiresAt).toBeGreaterThan(Date.now());
    }
  });

  it("rejects instead of upfront-only when upfront is below threshold", () => {
    mockedFind.mockReturnValue(null);
    const contract = makeContract({
      onAccepted: 5_000, // < 20_000 upfrontOnlyMinCredits
      onFulfilled: 90_000,
      deadlineHours: 18,
    });
    const result = evaluateContract(
      contract,
      makeCtx({ upfrontOnlyStrategy: true }),
      "X1-TEST"
    );
    expect(result.kind).toBe("REJECT");
  });

  it("rejects instead of upfront-only when deadline is beyond upfrontOnlyMaxDeadlineHours", () => {
    mockedFind.mockReturnValue(null);
    const contract = makeContract({
      onAccepted: 25_000,
      onFulfilled: 90_000,
      deadlineHours: 48, // beyond 24h cap
    });
    const result = evaluateContract(
      contract,
      makeCtx({ upfrontOnlyStrategy: true }),
      "X1-TEST"
    );
    expect(result.kind).toBe("REJECT");
  });
});
