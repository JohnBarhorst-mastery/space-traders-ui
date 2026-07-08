import { describe, expect, it } from "vitest";

import { classifySellError } from "@/lib/automation/ship-state-machine/shared/sell-execution";

describe("classifySellError", () => {
  it("classifies observed 'trade volume limit' error as RETRY_SMALLER (never JETTISON)", () => {
    // Real error string from JBARHORST-2A logs, 2026-07:
    //   Jettison fallback after sell failure ... message="Market transaction
    //   failed. Trade good PRECIOUS_STONES has a limit of 60 units per
    //   transaction."
    // The pre-refactor `shouldJettisonAfterSellError` returned true on this
    // string because it contained "market", causing the ship to jettison the
    // entire stack instead of retrying with a smaller batch.
    const result = classifySellError(
      "Market transaction failed. Trade good PRECIOUS_STONES has a limit of 60 units per transaction."
    );
    expect(result).toEqual({ kind: "RETRY_SMALLER", suggestedUnits: 60 });
  });

  it("classifies observed 'not listed at market' error as NOT_LISTED (never RETRY)", () => {
    // Real error string from JBARHORST-24 logs, 2026-07:
    //   Market sell failed. Trade good PLATINUM is not listed at market
    //   X1-G62-H59.
    // This is a genuine "wrong market" — the caller should reroute, not
    // retry.
    const result = classifySellError(
      "Market sell failed. Trade good PLATINUM is not listed at market X1-G62-H59."
    );
    expect(result).toEqual({ kind: "NOT_LISTED" });
  });

  it("classifies rate-limit errors as RETRY_LATER", () => {
    expect(classifySellError("Rate limit exceeded")).toEqual({
      kind: "RETRY_LATER",
    });
  });

  it("classifies 'trade volume' phrase as RETRY_SMALLER even without an extractable number", () => {
    expect(
      classifySellError("Sell failed: trade volume exceeded")
    ).toEqual({ kind: "RETRY_SMALLER" });
  });

  it("classifies 'not accepted' as NOT_LISTED", () => {
    expect(
      classifySellError("Good X is not accepted at this market")
    ).toEqual({ kind: "NOT_LISTED" });
  });

  it("classifies 'cannot be sold' as NOT_LISTED", () => {
    expect(classifySellError("This good cannot be sold here")).toEqual({
      kind: "NOT_LISTED",
    });
  });

  it("preserves message and code on unrecognised errors as FAILED", () => {
    const result = classifySellError("Something horrible happened", 500);
    expect(result).toEqual({
      kind: "FAILED",
      message: "Something horrible happened",
      code: 500,
    });
  });

  it("does not treat bare 'market' as jettisonable (regression: pre-refactor bug)", () => {
    // Any error message that mentions "market" — including retriable ones —
    // used to trigger jettison. Guard against re-introducing that class of
    // over-broad match.
    const result = classifySellError(
      "Market temporarily unavailable, please retry"
    );
    // Not NOT_LISTED and not RETRY_SMALLER — this is genuinely FAILED (the
    // classifier is conservative when phrasing is unfamiliar). Better to let
    // the retry surface as a task failure than to jettison cargo.
    expect(result.kind).toBe("FAILED");
  });

  it("extracts the numeric limit from 'limit of N units'", () => {
    const result = classifySellError(
      "Market transaction failed. Trade good FUEL has a limit of 40 units per transaction."
    );
    expect(result).toEqual({ kind: "RETRY_SMALLER", suggestedUnits: 40 });
  });
});
