import { describe, expect, it } from "vitest";

import type { AcquirePricingDataTaskMeta } from "@/lib/automation/types";
import { shouldCompleteAcquirePricingDataSinglePass } from "@/lib/automation/tasks/scan-market-policy";

describe("acquire pricing single-pass completion", () => {
  it("completes on wrap when singlePass is enabled", () => {
    const meta: AcquirePricingDataTaskMeta = {
      route: [{ waypointSymbol: "X1-TEST-A", hasMarket: true, hasShipyard: true }],
      routeIndex: 0,
      singlePass: true,
    };

    expect(shouldCompleteAcquirePricingDataSinglePass(meta, 0)).toBe(true);
  });

  it("does not complete when singlePass is disabled", () => {
    const meta: AcquirePricingDataTaskMeta = {
      route: [{ waypointSymbol: "X1-TEST-A", hasMarket: true, hasShipyard: true }],
      routeIndex: 0,
    };

    expect(shouldCompleteAcquirePricingDataSinglePass(meta, 0)).toBe(false);
  });

  it("does not complete on non-wrap index", () => {
    const meta: AcquirePricingDataTaskMeta = {
      route: [
        { waypointSymbol: "X1-TEST-A", hasMarket: true, hasShipyard: false },
        { waypointSymbol: "X1-TEST-B", hasMarket: false, hasShipyard: true },
      ],
      routeIndex: 0,
      singlePass: true,
    };

    expect(shouldCompleteAcquirePricingDataSinglePass(meta, 1)).toBe(false);
  });
});
