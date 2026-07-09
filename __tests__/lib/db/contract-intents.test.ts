import { beforeEach, describe, expect, it } from "vitest";

import {
  __resetContractIntentsForTests,
  deleteContractIntent,
  listContractIntents,
  upsertContractIntent,
} from "@/lib/db/contract-intents";

describe("contract-intents DB helpers", () => {
  beforeEach(() => {
    __resetContractIntentsForTests();
  });

  it("starts empty", () => {
    expect(listContractIntents()).toEqual([]);
  });

  it("inserts an ACCEPT intent with strategy + projections", () => {
    upsertContractIntent({
      contractId: "CONTRACT-1",
      action: "ACCEPT",
      strategy: "FULFILL",
      projectedNetProfit: 15_000,
      projectedCost: 5_000,
    });

    const rows = listContractIntents();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      contractId: "CONTRACT-1",
      action: "ACCEPT",
      strategy: "FULFILL",
      projectedNetProfit: 15_000,
      projectedCost: 5_000,
      onAcceptedCredits: null,
      expiresAt: null,
    });
    expect(rows[0].createdAt).toBeTypeOf("number");
  });

  it("inserts an UPFRONT_ONLY intent with onAcceptedCredits + expiresAt", () => {
    const expiresAt = Date.now() + 3_600_000;
    upsertContractIntent({
      contractId: "CONTRACT-2",
      action: "ACCEPT",
      strategy: "UPFRONT_ONLY",
      projectedNetProfit: 8_000,
      projectedCost: 0,
      onAcceptedCredits: 8_000,
      expiresAt,
    });

    const rows = listContractIntents();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      contractId: "CONTRACT-2",
      action: "ACCEPT",
      strategy: "UPFRONT_ONLY",
      onAcceptedCredits: 8_000,
      expiresAt,
    });
  });

  it("inserts a FULFILL intent without strategy or projections", () => {
    upsertContractIntent({
      contractId: "CONTRACT-3",
      action: "FULFILL",
    });

    const rows = listContractIntents();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      contractId: "CONTRACT-3",
      action: "FULFILL",
      strategy: null,
      projectedNetProfit: null,
      projectedCost: null,
    });
  });

  it("replaces a prior intent for the same contract (PK enforced)", () => {
    upsertContractIntent({
      contractId: "CONTRACT-1",
      action: "ACCEPT",
      strategy: "FULFILL",
    });
    upsertContractIntent({
      contractId: "CONTRACT-1",
      action: "FULFILL",
    });

    const rows = listContractIntents();
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("FULFILL");
    expect(rows[0].strategy).toBeNull();
  });

  it("deletes an intent by contractId", () => {
    upsertContractIntent({ contractId: "CONTRACT-1", action: "ACCEPT" });
    upsertContractIntent({ contractId: "CONTRACT-2", action: "FULFILL" });

    deleteContractIntent("CONTRACT-1");

    const rows = listContractIntents();
    expect(rows).toHaveLength(1);
    expect(rows[0].contractId).toBe("CONTRACT-2");
  });

  it("delete on non-existent contract is a no-op", () => {
    upsertContractIntent({ contractId: "CONTRACT-1", action: "ACCEPT" });

    deleteContractIntent("CONTRACT-NONEXISTENT");

    expect(listContractIntents()).toHaveLength(1);
  });

  it("lists multiple pending intents", () => {
    upsertContractIntent({ contractId: "CONTRACT-1", action: "ACCEPT" });
    upsertContractIntent({ contractId: "CONTRACT-2", action: "FULFILL" });
    upsertContractIntent({
      contractId: "CONTRACT-3",
      action: "ACCEPT",
      strategy: "UPFRONT_ONLY",
    });

    const rows = listContractIntents();
    expect(rows).toHaveLength(3);
    const ids = new Set(rows.map((r) => r.contractId));
    expect(ids).toEqual(new Set(["CONTRACT-1", "CONTRACT-2", "CONTRACT-3"]));
  });
});
