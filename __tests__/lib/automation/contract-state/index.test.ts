import { beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "@/lib/api/types";

// Mock the DB layer so tests are pure — they never touch SQLite.
type ContractStateRow = {
  contractId: string;
  factionSymbol: string;
  type: string;
  status:
    | "OFFERED"
    | "ACCEPTED"
    | "FULFILLED"
    | "EXPIRED"
    | "ABANDONED"
    | "REJECTED";
  acceptedAt: number | null;
  fulfilledAt: number | null;
  expiresAt: number;
  deadlineToAcceptAt: number | null;
  onAcceptedCredits: number;
  onFulfilledCredits: number;
  strategy: "FULFILL" | "UPFRONT_ONLY" | null;
  projectedNetProfit: number | null;
  projectedCost: number | null;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
};

type ContractTermRow = {
  contractId: string;
  tradeSymbol: string;
  destinationSymbol: string;
  unitsRequired: number;
  unitsFulfilled: number;
  lastSyncedAt: number;
};

// In-memory state for the mock DB.
const state = {
  contracts: new Map<string, ContractStateRow>(),
  terms: new Map<string, ContractTermRow>(), // key: contractId|tradeSymbol|destinationSymbol
};

function termKey(t: {
  contractId: string;
  tradeSymbol: string;
  destinationSymbol: string;
}) {
  return `${t.contractId}|${t.tradeSymbol}|${t.destinationSymbol}`;
}

vi.mock("@/lib/db/contracts", () => ({
  getContractStateRow: (contractId: string) =>
    state.contracts.get(contractId) ?? null,

  listContractsByStatus: (statuses: string[]) =>
    Array.from(state.contracts.values()).filter((c) =>
      statuses.includes(c.status)
    ),

  listActiveContracts: () =>
    Array.from(state.contracts.values()).filter(
      (c) => c.status === "OFFERED" || c.status === "ACCEPTED"
    ),

  getContractTermRows: (contractId: string) =>
    Array.from(state.terms.values()).filter((t) => t.contractId === contractId),

  getAcceptedContractTermRows: () => {
    const accepted = Array.from(state.contracts.values()).filter(
      (c) => c.status === "ACCEPTED"
    );
    const acceptedIds = new Set(accepted.map((c) => c.contractId));
    const terms = Array.from(state.terms.values()).filter((t) =>
      acceptedIds.has(t.contractId)
    );
    return terms.map((term) => ({
      contract: state.contracts.get(term.contractId)!,
      term,
    }));
  },

  upsertContractState: (input: Omit<ContractStateRow, "createdAt" | "updatedAt">) => {
    const now = Date.now();
    const existing = state.contracts.get(input.contractId);
    state.contracts.set(input.contractId, {
      ...(input as unknown as ContractStateRow),
      strategy: input.strategy ?? null,
      projectedNetProfit: input.projectedNetProfit ?? null,
      projectedCost: input.projectedCost ?? null,
      notes: input.notes ?? null,
      acceptedAt: input.acceptedAt ?? null,
      fulfilledAt: input.fulfilledAt ?? null,
      deadlineToAcceptAt: input.deadlineToAcceptAt ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  },

  updateContractStatus: (params: {
    contractId: string;
    status: ContractStateRow["status"];
    fulfilledAt?: number | null;
    acceptedAt?: number | null;
    strategy?: ContractStateRow["strategy"] | null;
    notes?: string | null;
    projectedNetProfit?: number | null;
    projectedCost?: number | null;
  }) => {
    const existing = state.contracts.get(params.contractId);
    if (!existing) return;
    state.contracts.set(params.contractId, {
      ...existing,
      status: params.status,
      fulfilledAt:
        params.fulfilledAt !== undefined ? params.fulfilledAt : existing.fulfilledAt,
      acceptedAt:
        params.acceptedAt !== undefined ? params.acceptedAt : existing.acceptedAt,
      strategy: params.strategy !== undefined ? params.strategy : existing.strategy,
      notes: params.notes !== undefined ? params.notes : existing.notes,
      updatedAt: Date.now(),
    });
  },

  upsertContractTerm: (input: Omit<ContractTermRow, "lastSyncedAt">) => {
    state.terms.set(termKey(input), {
      ...input,
      lastSyncedAt: Date.now(),
    });
  },

  deleteContractTerms: (contractId: string) => {
    for (const [key, term] of state.terms) {
      if (term.contractId === contractId) state.terms.delete(key);
    }
  },

  deleteContractState: (contractId: string) => {
    state.contracts.delete(contractId);
    for (const [key, term] of state.terms) {
      if (term.contractId === contractId) state.terms.delete(key);
    }
  },

  markContractsExpiredIfPastDeadline: (now: number) => {
    let changed = 0;
    for (const [id, c] of state.contracts) {
      if (
        (c.status === "ACCEPTED" || c.status === "OFFERED") &&
        c.expiresAt < now
      ) {
        state.contracts.set(id, {
          ...c,
          status: "EXPIRED",
          updatedAt: now,
        });
        changed++;
      }
    }
    return changed;
  },
}));

// Import AFTER mocks so the module resolves against the mocked DB.
import {
  __test_only,
  getContractState,
  getOutstandingNeeds,
  canReserveUnits,
  markExpiredIfPastDeadline,
  reconcileFromServer,
  recordAccept,
  recordDelivery,
  recordFulfill,
  recordRejection,
} from "@/lib/automation/contract-state";

const { projectStatus, parseIsoOrNull } = __test_only;

type ApiContract = components["schemas"]["Contract"];

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function isoIn(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3_600_000).toISOString();
}

function makeApiContract(overrides: {
  id?: string;
  factionSymbol?: string;
  type?: "PROCUREMENT" | "TRANSPORT" | "SHUTTLE";
  accepted?: boolean;
  fulfilled?: boolean;
  onAccepted?: number;
  onFulfilled?: number;
  deadlineHours?: number;
  deadlineToAcceptHours?: number | null;
  deliver?: Array<{
    tradeSymbol: string;
    destinationSymbol?: string;
    unitsRequired: number;
    unitsFulfilled?: number;
  }>;
}): ApiContract {
  return {
    id: overrides.id ?? "CONTRACT-1",
    factionSymbol: overrides.factionSymbol ?? "COSMIC",
    type: overrides.type ?? "PROCUREMENT",
    accepted: overrides.accepted ?? false,
    fulfilled: overrides.fulfilled ?? false,
    expiration: isoIn(overrides.deadlineHours ?? 24),
    deadlineToAccept:
      overrides.deadlineToAcceptHours === null
        ? undefined
        : isoIn(overrides.deadlineToAcceptHours ?? 12),
    terms: {
      deadline: isoIn(overrides.deadlineHours ?? 24),
      payment: {
        onAccepted: overrides.onAccepted ?? 5_000,
        onFulfilled: overrides.onFulfilled ?? 50_000,
      },
      deliver: (overrides.deliver ?? [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 0 },
      ]).map((d) => ({
        tradeSymbol: d.tradeSymbol,
        destinationSymbol: d.destinationSymbol ?? "X1-TEST-A1",
        unitsRequired: d.unitsRequired,
        unitsFulfilled: d.unitsFulfilled ?? 0,
      })),
    },
  } as ApiContract;
}

beforeEach(() => {
  state.contracts.clear();
  state.terms.clear();
});

// ─── parseIsoOrNull ──────────────────────────────────────────────────────────

describe("parseIsoOrNull", () => {
  it("parses valid ISO strings", () => {
    const ms = parseIsoOrNull("2026-01-01T00:00:00Z");
    expect(ms).toBe(Date.parse("2026-01-01T00:00:00Z"));
  });

  it("returns null for undefined / null", () => {
    expect(parseIsoOrNull(undefined)).toBeNull();
    expect(parseIsoOrNull(null)).toBeNull();
  });

  it("returns null for unparseable input", () => {
    expect(parseIsoOrNull("not-a-date")).toBeNull();
  });
});

// ─── projectStatus ────────────────────────────────────────────────────────────

describe("projectStatus", () => {
  const now = Date.now();

  it("returns FULFILLED when server marks contract fulfilled", () => {
    const contract = makeApiContract({ accepted: true, fulfilled: true });
    expect(projectStatus(contract, null, now)).toBe("FULFILLED");
  });

  it("returns EXPIRED when accepted contract's deadline has passed", () => {
    const contract = makeApiContract({ accepted: true, deadlineHours: -1 });
    expect(projectStatus(contract, null, now)).toBe("EXPIRED");
  });

  it("returns ACCEPTED when server flag is true and deadline is in the future", () => {
    const contract = makeApiContract({ accepted: true, deadlineHours: 24 });
    expect(projectStatus(contract, null, now)).toBe("ACCEPTED");
  });

  it("returns EXPIRED for an unaccepted contract whose deadline has passed", () => {
    const contract = makeApiContract({ accepted: false, deadlineHours: -1 });
    expect(projectStatus(contract, null, now)).toBe("EXPIRED");
  });

  it("returns OFFERED for a fresh unaccepted contract", () => {
    const contract = makeApiContract({ accepted: false, deadlineHours: 24 });
    expect(projectStatus(contract, null, now)).toBe("OFFERED");
  });

  it("preserves local REJECTED status for unaccepted contracts", () => {
    const contract = makeApiContract({ accepted: false, deadlineHours: 24 });
    const local = { status: "REJECTED" } as unknown as Parameters<typeof projectStatus>[1];
    expect(projectStatus(contract, local, now)).toBe("REJECTED");
  });

  it("preserves local ABANDONED status", () => {
    const contract = makeApiContract({ accepted: false, deadlineHours: 24 });
    const local = { status: "ABANDONED" } as unknown as Parameters<typeof projectStatus>[1];
    expect(projectStatus(contract, local, now)).toBe("ABANDONED");
  });

  it("prefers server ACCEPTED over local REJECTED", () => {
    // A rejected contract that somehow got accepted (edge case; e.g. race
    // condition where UI accepted after rejection was recorded) should follow
    // the server truth.
    const contract = makeApiContract({ accepted: true, deadlineHours: 24 });
    const local = { status: "REJECTED" } as unknown as Parameters<typeof projectStatus>[1];
    expect(projectStatus(contract, local, now)).toBe("ACCEPTED");
  });
});

// ─── reconcileFromServer ─────────────────────────────────────────────────────

describe("reconcileFromServer", () => {
  it("creates a new OFFERED row for a freshly-seen contract", () => {
    const contract = makeApiContract({ id: "NEW-1" });
    reconcileFromServer([contract]);
    const row = getContractState("NEW-1");
    expect(row?.status).toBe("OFFERED");
    expect(row?.onFulfilledCredits).toBe(50_000);
    expect(row?.onAcceptedCredits).toBe(5_000);
  });

  it("preserves acceptedAt across subsequent reconciles", () => {
    const c1 = makeApiContract({ id: "C1", accepted: true });
    reconcileFromServer([c1]);
    const acceptedAt = getContractState("C1")?.acceptedAt;
    expect(acceptedAt).toBeTypeOf("number");

    // Later reconcile.
    reconcileFromServer([c1]);
    expect(getContractState("C1")?.acceptedAt).toBe(acceptedAt);
  });

  it("prunes OFFERED rows the server no longer returns", () => {
    reconcileFromServer([
      makeApiContract({ id: "STALE", accepted: false }),
      makeApiContract({ id: "KEEP", accepted: false }),
    ]);
    expect(getContractState("STALE")).not.toBeNull();
    expect(getContractState("KEEP")).not.toBeNull();

    // Reconcile with only KEEP present — STALE was withdrawn server-side.
    reconcileFromServer([makeApiContract({ id: "KEEP", accepted: false })]);
    expect(getContractState("STALE")).toBeNull();
    expect(getContractState("KEEP")).not.toBeNull();
  });

  it("preserves ACCEPTED rows even if the server drops them (defensive)", () => {
    reconcileFromServer([makeApiContract({ id: "GHOST", accepted: true })]);
    expect(getContractState("GHOST")?.status).toBe("ACCEPTED");

    // Server no longer returns it — do NOT prune accepted contracts silently
    // (they might come back on next sync; this is defensive).
    reconcileFromServer([]);
    expect(getContractState("GHOST")?.status).toBe("ACCEPTED");
  });

  it("prunes REJECTED rows when the server drops them (so we can reconsider a new contract)", () => {
    // Simulate: we rejected contract X, then it disappeared server-side.
    // On next reconcile the REJECTED row should be dropped so the fresh
    // contract (if it comes back) can be evaluated on its own merits.
    reconcileFromServer([makeApiContract({ id: "R1", accepted: false })]);
    recordRejection({
      contract: makeApiContract({ id: "R1", accepted: false }),
      reason: "no acquisition path",
    });
    expect(getContractState("R1")?.status).toBe("REJECTED");

    reconcileFromServer([]);
    expect(getContractState("R1")).toBeNull();
  });
});

// ─── recordAccept / recordDelivery / recordFulfill ────────────────────────────

describe("record{Accept,Delivery,Fulfill}", () => {
  it("recordAccept transitions to ACCEPTED and stores strategy + projections", () => {
    const contract = makeApiContract({ id: "A1", accepted: true });
    recordAccept({
      contract,
      strategy: "FULFILL",
      projectedNetProfit: 12_345,
      projectedCost: 3_000,
      notes: "test",
    });
    const row = getContractState("A1")!;
    expect(row.status).toBe("ACCEPTED");
    expect(row.strategy).toBe("FULFILL");
    expect(row.projectedNetProfit).toBe(12_345);
    expect(row.projectedCost).toBe(3_000);
    expect(row.notes).toBe("test");
  });

  it("recordDelivery updates term unitsFulfilled without transitioning status", () => {
    const c = makeApiContract({
      id: "D1",
      accepted: true,
      deliver: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 0 }],
    });
    recordAccept({ contract: c, strategy: "FULFILL" });
    expect(getContractState("D1")?.status).toBe("ACCEPTED");

    // Server response after partial delivery.
    const partial = makeApiContract({
      id: "D1",
      accepted: true,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 40 },
      ],
    });
    recordDelivery(partial);

    // Status unchanged.
    expect(getContractState("D1")?.status).toBe("ACCEPTED");
    // Terms updated.
    const needs = getOutstandingNeeds();
    expect(needs).toHaveLength(1);
    expect(needs[0].unitsRemaining).toBe(60);
  });

  it("recordFulfill transitions to FULFILLED and stamps fulfilledAt", () => {
    const c = makeApiContract({ id: "F1", accepted: true, fulfilled: true });
    recordAccept({ contract: c, strategy: "FULFILL" });
    recordFulfill(c);
    const row = getContractState("F1")!;
    expect(row.status).toBe("FULFILLED");
    expect(row.fulfilledAt).toBeTypeOf("number");
  });
});

// ─── recordRejection ─────────────────────────────────────────────────────────

describe("recordRejection", () => {
  it("transitions to REJECTED and stores reason in notes", () => {
    const contract = makeApiContract({ id: "REJ-1" });
    recordRejection({ contract, reason: "no known acquisition path" });
    const row = getContractState("REJ-1")!;
    expect(row.status).toBe("REJECTED");
    expect(row.notes).toBe("no known acquisition path");
    expect(row.strategy).toBeNull();
  });

  it("preserves prior projectedNetProfit / projectedCost from earlier evaluation", () => {
    // Simulate: earlier we accepted then later abandoned; projections were
    // stored on accept. Now we reject a fresh offer of the same contract id.
    const contract = makeApiContract({ id: "REJ-2" });
    recordAccept({
      contract,
      strategy: "FULFILL",
      projectedNetProfit: 12_345,
      projectedCost: 678,
    });
    recordRejection({ contract, reason: "changed our minds" });
    const row = getContractState("REJ-2")!;
    expect(row.status).toBe("REJECTED");
    expect(row.projectedNetProfit).toBe(12_345);
    expect(row.projectedCost).toBe(678);
  });

  it("overwrites strategy to null even if previously set", () => {
    const contract = makeApiContract({ id: "REJ-3" });
    recordAccept({ contract, strategy: "UPFRONT_ONLY" });
    recordRejection({ contract, reason: "test" });
    expect(getContractState("REJ-3")?.strategy).toBeNull();
  });
});

// ─── getOutstandingNeeds ──────────────────────────────────────────────────────

describe("getOutstandingNeeds", () => {
  it("returns needs only for ACCEPTED contracts", () => {
    reconcileFromServer([
      makeApiContract({ id: "OFFER-1", accepted: false }),
    ]);
    expect(getOutstandingNeeds()).toEqual([]);
  });

  it("excludes UPFRONT_ONLY strategy contracts", () => {
    const c = makeApiContract({ id: "U1", accepted: true });
    recordAccept({ contract: c, strategy: "UPFRONT_ONLY" });
    expect(getOutstandingNeeds()).toEqual([]);
  });

  it("computes pricePerUnit = onFulfilled / totalUnitsAcrossTerms for single-term", () => {
    const c = makeApiContract({
      id: "P1",
      accepted: true,
      onFulfilled: 10_000,
      deliver: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100 }],
    });
    recordAccept({ contract: c, strategy: "FULFILL" });
    const needs = getOutstandingNeeds();
    expect(needs).toHaveLength(1);
    expect(needs[0].pricePerUnit).toBe(100);
    expect(needs[0].unitsRemaining).toBe(100);
  });

  it("distributes pricePerUnit across multi-term contracts", () => {
    // onFulfilled 30_000 / (50 + 100 = 150 total units) = 200 per unit
    const c = makeApiContract({
      id: "M1",
      accepted: true,
      onFulfilled: 30_000,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 50 },
        { tradeSymbol: "COPPER_ORE", unitsRequired: 100 },
      ],
    });
    recordAccept({ contract: c, strategy: "FULFILL" });
    const needs = getOutstandingNeeds();
    expect(needs).toHaveLength(2);
    for (const n of needs) {
      expect(n.pricePerUnit).toBe(200);
    }
  });

  it("subtracts unitsFulfilled from unitsRemaining", () => {
    const c = makeApiContract({
      id: "R1",
      accepted: true,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 25 },
      ],
    });
    recordAccept({ contract: c, strategy: "FULFILL" });
    const needs = getOutstandingNeeds();
    expect(needs[0].unitsRemaining).toBe(75);
  });

  it("excludes fully-delivered terms", () => {
    const c = makeApiContract({
      id: "F2",
      accepted: true,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 100 },
        { tradeSymbol: "COPPER_ORE", unitsRequired: 50, unitsFulfilled: 20 },
      ],
    });
    recordAccept({ contract: c, strategy: "FULFILL" });
    const needs = getOutstandingNeeds();
    expect(needs).toHaveLength(1);
    expect(needs[0].tradeSymbol).toBe("COPPER_ORE");
    expect(needs[0].unitsRemaining).toBe(30);
  });
});

// ─── canReserveUnits ──────────────────────────────────────────────────────────

describe("canReserveUnits", () => {
  it("returns 0 for an unknown contract/term", () => {
    expect(
      canReserveUnits({
        contractId: "MISSING",
        tradeSymbol: "IRON_ORE",
        destinationSymbol: "X1-TEST-A1",
        requested: 100,
      })
    ).toBe(0);
  });

  it("caps at remaining unfulfilled units", () => {
    const c = makeApiContract({
      id: "C1",
      accepted: true,
      deliver: [
        { tradeSymbol: "IRON_ORE", unitsRequired: 100, unitsFulfilled: 40 },
      ],
    });
    recordAccept({ contract: c, strategy: "FULFILL" });
    expect(
      canReserveUnits({
        contractId: "C1",
        tradeSymbol: "IRON_ORE",
        destinationSymbol: "X1-TEST-A1",
        requested: 100,
      })
    ).toBe(60);
  });

  it("returns requested when it's below the cap", () => {
    const c = makeApiContract({
      id: "C2",
      accepted: true,
      deliver: [{ tradeSymbol: "IRON_ORE", unitsRequired: 100 }],
    });
    recordAccept({ contract: c, strategy: "FULFILL" });
    expect(
      canReserveUnits({
        contractId: "C2",
        tradeSymbol: "IRON_ORE",
        destinationSymbol: "X1-TEST-A1",
        requested: 25,
      })
    ).toBe(25);
  });
});

// ─── markExpiredIfPastDeadline ────────────────────────────────────────────────

describe("markExpiredIfPastDeadline", () => {
  it("transitions ACCEPTED past-deadline contracts to EXPIRED", () => {
    const c = makeApiContract({ id: "E1", accepted: true, deadlineHours: -1 });
    // Store an accepted row with a past deadline directly via record.
    recordAccept({ contract: c, strategy: "FULFILL" });

    // reconcileFromServer sees deadline < now → EXPIRED. But recordAccept
    // wrote ACCEPTED. Sweep should fix it.
    const changed = markExpiredIfPastDeadline(Date.now());
    expect(changed).toBeGreaterThanOrEqual(1);
    expect(getContractState("E1")?.status).toBe("EXPIRED");
  });

  it("leaves fresh contracts alone", () => {
    const c = makeApiContract({ id: "F1", accepted: true, deadlineHours: 24 });
    recordAccept({ contract: c, strategy: "FULFILL" });
    const changed = markExpiredIfPastDeadline(Date.now());
    expect(changed).toBe(0);
    expect(getContractState("F1")?.status).toBe("ACCEPTED");
  });
});
