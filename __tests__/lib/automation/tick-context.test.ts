import { describe, expect, it } from "vitest";

import type { components } from "@/lib/api/types";
import {
  makeExecuteContext,
  makePlanContext,
  getMutatingApiClient,
  getReadApiClient,
  type PlanContext,
  type ExecuteContext,
  type TickSnapshot,
} from "@/lib/automation/tick-context";
import { getSettings } from "@/lib/settings";

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeSnapshot(overrides: Partial<TickSnapshot> = {}): TickSnapshot {
  return {
    ships: [],
    agent: {
      accountId: "AGENT-ID",
      symbol: "AGENT-1",
      headquarters: "X1-TEST-A",
      credits: 100_000,
      startingFaction: "COSMIC",
      shipCount: 0,
    } as components["schemas"]["Agent"],
    topOfTickBusyShips: new Set(),
    ...overrides,
  };
}

function makeBase() {
  return {
    token: "TEST_TOKEN",
    resetDate: new Date("2026-07-09T00:00:00.000Z"),
    settings: getSettings(),
    snapshot: makeSnapshot(),
    onContractStateChanged: () => {},
  };
}

// ─── Constructors ─────────────────────────────────────────────────────────────

describe("makePlanContext", () => {
  it("returns a PlanContext with all base fields", () => {
    const base = makeBase();
    const ctx: PlanContext = makePlanContext(base);

    expect(ctx.token).toBe(base.token);
    expect(ctx.resetDate).toBe(base.resetDate);
    expect(ctx.settings).toBe(base.settings);
    expect(ctx.snapshot).toBe(base.snapshot);
    expect(ctx.onContractStateChanged).toBe(base.onContractStateChanged);
  });

  it("does not add a canMutate marker", () => {
    const ctx = makePlanContext(makeBase()) as PlanContext & {
      canMutate?: unknown;
    };
    expect(ctx.canMutate).toBeUndefined();
  });
});

describe("makeExecuteContext", () => {
  it("promotes a PlanContext to an ExecuteContext by adding canMutate", () => {
    const plan = makePlanContext(makeBase());
    const exec: ExecuteContext = makeExecuteContext(plan);

    expect(exec.canMutate).toBe(true);
    expect(exec.token).toBe(plan.token);
    expect(exec.snapshot).toBe(plan.snapshot);
  });

  it("does not mutate the original PlanContext (retains reference safety)", () => {
    const plan = makePlanContext(makeBase()) as PlanContext & {
      canMutate?: unknown;
    };
    makeExecuteContext(plan);
    expect(plan.canMutate).toBeUndefined();
  });
});

// ─── API client helpers ───────────────────────────────────────────────────────

describe("getMutatingApiClient", () => {
  it("returns a client when given an ExecuteContext", () => {
    const exec = makeExecuteContext(makePlanContext(makeBase()));
    const client = getMutatingApiClient(exec);
    expect(client).toBeDefined();
    expect(typeof client.POST).toBe("function");
    expect(typeof client.PATCH).toBe("function");
    expect(typeof client.DELETE).toBe("function");
    expect(typeof client.GET).toBe("function");
  });

  // Compile-time enforcement: `getMutatingApiClient(planCtx)` must NOT type-check.
  // Vitest can't assert TS errors directly, but we can document the intended
  // shape here. Any regression that widens the signature to accept PlanContext
  // would be caught by the tsc CI step.
  it.skip("type-level: refuses PlanContext (verified by tsc, not runtime)", () => {
    // Intentionally not compiled. Do not un-skip.
  });
});

describe("getReadApiClient", () => {
  it("returns a client when given a PlanContext", () => {
    const plan = makePlanContext(makeBase());
    const client = getReadApiClient(plan);
    expect(client).toBeDefined();
    expect(typeof client.GET).toBe("function");
  });

  it("accepts an ExecuteContext (which is a subtype of PlanContext)", () => {
    const exec = makeExecuteContext(makePlanContext(makeBase()));
    const client = getReadApiClient(exec);
    expect(client).toBeDefined();
  });
});

// ─── TickSnapshot shape ───────────────────────────────────────────────────────

describe("TickSnapshot", () => {
  it("carries top-of-tick busy-ship set", () => {
    const snapshot = makeSnapshot({
      topOfTickBusyShips: new Set(["JBARHORST-1", "JBARHORST-20"]),
    });
    expect(snapshot.topOfTickBusyShips.has("JBARHORST-1")).toBe(true);
    expect(snapshot.topOfTickBusyShips.has("JBARHORST-20")).toBe(true);
    expect(snapshot.topOfTickBusyShips.has("JBARHORST-21")).toBe(false);
  });

  it("carries the agent record for Plan-phase credit reads", () => {
    const snapshot = makeSnapshot();
    expect(snapshot.agent.credits).toBe(100_000);
    expect(snapshot.agent.symbol).toBe("AGENT-1");
  });
});
