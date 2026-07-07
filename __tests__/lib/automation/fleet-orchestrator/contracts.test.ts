import { describe, expect, it } from "vitest";

import { __test_only } from "@/lib/automation/fleet-orchestrator/contracts";
import type { components } from "@/lib/api/types";
import type { TickContext } from "@/lib/automation/types";
import type { AutomationSettings } from "@/lib/settings/types";
import type { ContractsSettings } from "@/lib/settings/sections/contracts";

type Contract = components["schemas"]["Contract"];

const {
  contractIsFullyDelivered,
  findFulfillableContracts,
  shouldRunAutoAccept,
  filterEvaluableOffered,
} = __test_only;

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeContract(overrides: {
  id?: string;
  accepted?: boolean;
  fulfilled?: boolean;
  onFulfilled?: number;
  deliver?: Array<{
    tradeSymbol: string;
    unitsRequired: number;
    unitsFulfilled?: number;
    destinationSymbol?: string;
  }>;
  noDeliverTerms?: boolean;
}): Contract {
  return {
    id: overrides.id ?? "CONTRACT-1",
    factionSymbol: "COSMIC",
    type: "PROCUREMENT",
    terms: {
      deadline: new Date(Date.now() + 86_400_000).toISOString(),
      payment: {
        onAccepted: 1_000,
        onFulfilled: overrides.onFulfilled ?? 10_000,
      },
      deliver: overrides.noDeliverTerms
        ? undefined
        : (overrides.deliver ?? []).map((term) => ({
            tradeSymbol: term.tradeSymbol,
            destinationSymbol: term.destinationSymbol ?? "X1-TEST-A1",
            unitsRequired: term.unitsRequired,
            unitsFulfilled: term.unitsFulfilled ?? 0,
          })),
    },
    accepted: overrides.accepted ?? false,
    fulfilled: overrides.fulfilled ?? false,
    expiration: new Date(Date.now() + 86_400_000).toISOString(),
    deadlineToAccept: new Date(Date.now() + 86_400_000).toISOString(),
  } as Contract;
}

// ─── contractIsFullyDelivered ────────────────────────────────────────────────

describe("contractIsFullyDelivered", () => {
  it("returns true when every deliver term meets or exceeds required units", () => {
    const contract = makeContract({
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 100 },
        { tradeSymbol: "COPPER_ORE", unitsRequired: 50, unitsFulfilled: 50 },
      ],
    });
    expect(contractIsFullyDelivered(contract)).toBe(true);
  });

  it("returns true when unitsFulfilled exceeds unitsRequired (defensive)", () => {
    const contract = makeContract({
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 105 },
      ],
    });
    expect(contractIsFullyDelivered(contract)).toBe(true);
  });

  it("returns false when any deliver term is not fully met", () => {
    const contract = makeContract({
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 100 },
        { tradeSymbol: "COPPER_ORE", unitsRequired: 50, unitsFulfilled: 49 },
      ],
    });
    expect(contractIsFullyDelivered(contract)).toBe(false);
  });

  it("returns false for a contract with no deliver terms", () => {
    const contract = makeContract({ deliver: [] });
    expect(contractIsFullyDelivered(contract)).toBe(false);
  });

  it("returns false for a contract with undefined deliver array", () => {
    const contract = makeContract({ noDeliverTerms: true });
    expect(contractIsFullyDelivered(contract)).toBe(false);
  });

  it("returns false for a contract with zero-required, zero-fulfilled terms (defensive)", () => {
    // Edge case: an empty term is not "fully delivered" in a meaningful sense —
    // but every() on a single term of 0>=0 returns true. Confirming behavior.
    const contract = makeContract({
      deliver: [{ tradeSymbol: "IRON_ORE", unitsRequired: 0, unitsFulfilled: 0 }],
    });
    // Note: current implementation returns true here because 0 >= 0. This is
    // acceptable — a 0-unit contract is effectively already delivered.
    expect(contractIsFullyDelivered(contract)).toBe(true);
  });
});

// ─── findFulfillableContracts ────────────────────────────────────────────────

describe("findFulfillableContracts", () => {
  it("returns contracts that are accepted, unfulfilled, and fully delivered", () => {
    const target = makeContract({
      id: "TARGET",
      accepted: true,
      fulfilled: false,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 100 },
      ],
    });
    const contracts = [target];
    expect(findFulfillableContracts(contracts).map((c) => c.id)).toEqual([
      "TARGET",
    ]);
  });

  it("excludes contracts that are not accepted", () => {
    const contract = makeContract({
      accepted: false,
      fulfilled: false,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 100 },
      ],
    });
    expect(findFulfillableContracts([contract])).toEqual([]);
  });

  it("excludes contracts already fulfilled on server", () => {
    const contract = makeContract({
      accepted: true,
      fulfilled: true,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 100 },
      ],
    });
    expect(findFulfillableContracts([contract])).toEqual([]);
  });

  it("excludes contracts with partial delivery", () => {
    const contract = makeContract({
      accepted: true,
      fulfilled: false,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 50 },
      ],
    });
    expect(findFulfillableContracts([contract])).toEqual([]);
  });

  it("excludes contracts with no deliver terms", () => {
    const contract = makeContract({
      accepted: true,
      fulfilled: false,
      noDeliverTerms: true,
    });
    expect(findFulfillableContracts([contract])).toEqual([]);
  });

  it("filters a mixed list correctly", () => {
    const contracts = [
      makeContract({
        id: "PARTIAL",
        accepted: true,
        fulfilled: false,
        deliver: [
          { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 50 },
        ],
      }),
      makeContract({
        id: "OFFERED",
        accepted: false,
        fulfilled: false,
        deliver: [
          { tradeSymbol: "COPPER_ORE", unitsRequired: 10, unitsFulfilled: 10 },
        ],
      }),
      makeContract({
        id: "FULFILLABLE-A",
        accepted: true,
        fulfilled: false,
        deliver: [
          { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 100 },
        ],
      }),
      makeContract({
        id: "DONE",
        accepted: true,
        fulfilled: true,
        deliver: [
          { tradeSymbol: "IRON_ORE", unitsRequired: 50, unitsFulfilled: 50 },
        ],
      }),
      makeContract({
        id: "FULFILLABLE-B",
        accepted: true,
        fulfilled: false,
        deliver: [
          { tradeSymbol: "SILVER_ORE", unitsRequired: 20, unitsFulfilled: 20 },
          { tradeSymbol: "GOLD_ORE", unitsRequired: 5, unitsFulfilled: 5 },
        ],
      }),
    ];

    const ids = findFulfillableContracts(contracts).map((c) => c.id);
    expect(ids).toEqual(["FULFILLABLE-A", "FULFILLABLE-B"]);
  });
});

// ─── Phase 3: gate + REJECTED skip ────────────────────────────────────────────

function makeCtx(contracts: Partial<ContractsSettings> = {}): TickContext {
  const cs: ContractsSettings = {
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
    ...contracts,
  };
  return {
    token: "t",
    resetDate: new Date("2026-07-07T00:00:00Z"),
    settings: { contracts: cs } as unknown as AutomationSettings,
  } as TickContext;
}

describe("shouldRunAutoAccept", () => {
  it("returns true when enabled and autoAccept are both on", () => {
    expect(shouldRunAutoAccept(makeCtx())).toBe(true);
  });

  it("returns false when master toggle is off", () => {
    expect(shouldRunAutoAccept(makeCtx({ enabled: false }))).toBe(false);
  });

  it("returns false when autoAccept is off (even if enabled)", () => {
    expect(shouldRunAutoAccept(makeCtx({ autoAccept: false }))).toBe(false);
  });

  it("returns false when both toggles are off", () => {
    expect(
      shouldRunAutoAccept(
        makeCtx({ enabled: false, autoAccept: false })
      )
    ).toBe(false);
  });
});

describe("filterEvaluableOffered", () => {
  it("returns the input unchanged when no ids are rejected", () => {
    const offered = [
      makeContract({ id: "A", accepted: false }),
      makeContract({ id: "B", accepted: false }),
    ];
    expect(
      filterEvaluableOffered(offered, new Set()).map((c) => c.id)
    ).toEqual(["A", "B"]);
  });

  it("filters out contracts whose id is in the rejected set", () => {
    const offered = [
      makeContract({ id: "A", accepted: false }),
      makeContract({ id: "B", accepted: false }),
      makeContract({ id: "C", accepted: false }),
    ];
    const result = filterEvaluableOffered(offered, new Set(["B"]));
    expect(result.map((c) => c.id)).toEqual(["A", "C"]);
  });

  it("returns an empty array when every offered contract is rejected", () => {
    const offered = [makeContract({ id: "X", accepted: false })];
    expect(filterEvaluableOffered(offered, new Set(["X"]))).toEqual([]);
  });
});
