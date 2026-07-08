import "server-only";

import type { components } from "@/lib/api/types";
import type { TickContext } from "@/lib/automation/types";
import {
  findCheapestAcquisitionInReach,
  type AcquisitionPlan,
} from "@/lib/automation/contracts/acquisition";

type Contract = components["schemas"]["Contract"];

/**
 * Decision output for the smart-accept valuation.
 *
 * REJECT: contract does not meet our thresholds; caller persists a rejection
 *         row (via `recordRejection`) so we don't re-evaluate every tick.
 *
 * ACCEPT_FOR_FULFILL: contract is profitable at our margin threshold and every
 *                     required good has a known in-reach acquisition path.
 *                     `projectedNetProfit` and `projectedCost` are stored for
 *                     post-mortem analysis.
 *
 * ACCEPT_UPFRONT_ONLY: contract is not fulfillable (no acquisition path) but
 *                      the `onAccepted` upfront is large enough and the deadline
 *                      close enough to justify pocketing the upfront and letting
 *                      the contract expire. Requires `upfrontOnlyStrategy` toggle.
 */
export type AcceptDecision =
  | { kind: "REJECT"; reason: string }
  | {
      kind: "ACCEPT_FOR_FULFILL";
      projectedNetProfit: number;
      projectedCost: number;
      acquisitionPlans: AcquisitionPlan[];
    }
  | {
      kind: "ACCEPT_UPFRONT_ONLY";
      onAcceptedCredits: number;
      expiresAt: number;
    };

const HOUR_MS = 3_600_000;

/**
 * Evaluate a single offered contract against the smart-accept policy defined
 * in `.opencode/plans/contract-automation.md` §Phase 3.
 *
 * Pure function: no I/O beyond the acquisition helper (which reads market
 * snapshots + waypoints from the DB layer). No API calls, no state writes.
 *
 * Decision tree summary:
 *   1. Try to plan acquisition for every deliver term.
 *   2. If any term has no acquisition path:
 *      - If UPFRONT_ONLY is enabled and the upfront is large enough with a
 *        near deadline, return ACCEPT_UPFRONT_ONLY.
 *      - Else REJECT.
 *   3. If deadline < minHoursBeforeDeadline, REJECT.
 *   4. Compute net profit: (onAccepted + onFulfilled) − Σ(units × unitPrice)
 *      minus fuel cost if `includeFuelCostInMargin` is on.
 *   5. If netProfit < 0, REJECT (negative net).
 *   6. If netProfit / totalPayment < minMargin, REJECT.
 *   7. Else ACCEPT_FOR_FULFILL with projections stored.
 */
export function evaluateContract(
  contract: Contract,
  ctx: TickContext,
  systemSymbol: string
): AcceptDecision {
  const settings = ctx.settings.contracts;
  const now = Date.now();

  const deliverTerms = contract.terms.deliver ?? [];
  if (deliverTerms.length === 0) {
    return { kind: "REJECT", reason: "contract has no deliver terms" };
  }

  const onAccepted = contract.terms.payment.onAccepted;
  const onFulfilled = contract.terms.payment.onFulfilled;
  const totalPayment = onAccepted + onFulfilled;

  const deadlineMs = Date.parse(contract.terms.deadline);
  const hoursRemaining = Number.isFinite(deadlineMs)
    ? (deadlineMs - now) / HOUR_MS
    : 0;

  // Try to plan acquisition for every deliver term.
  const plans: AcquisitionPlan[] = [];
  let acquisitionFailure = false;
  let firstMissing: string | null = null;
  for (const term of deliverTerms) {
    const plan = findCheapestAcquisitionInReach(
      term.tradeSymbol,
      term.destinationSymbol,
      systemSymbol,
      ctx.resetDate,
      ctx.settings.routing,
    );
    if (!plan) {
      acquisitionFailure = true;
      firstMissing = term.tradeSymbol;
      break;
    }
    plans.push(plan);
  }

  if (acquisitionFailure) {
    if (
      settings.upfrontOnlyStrategy &&
      onAccepted >= settings.upfrontOnlyMinCredits &&
      hoursRemaining <= settings.upfrontOnlyMaxDeadlineHours
    ) {
      return {
        kind: "ACCEPT_UPFRONT_ONLY",
        onAcceptedCredits: onAccepted,
        expiresAt: Number.isFinite(deadlineMs) ? deadlineMs : now,
      };
    }
    return {
      kind: "REJECT",
      reason: `no known acquisition path for ${firstMissing ?? "required good"}`,
    };
  }

  if (hoursRemaining < settings.minHoursBeforeDeadline) {
    return { kind: "REJECT", reason: "insufficient time to fulfill" };
  }

  // Cost math. plans[i] corresponds 1:1 with deliverTerms[i].
  let acquireCost = 0;
  let fuelCost = 0;
  for (let i = 0; i < deliverTerms.length; i++) {
    const term = deliverTerms[i];
    const plan = plans[i];
    acquireCost += term.unitsRequired * plan.unitPurchasePrice;
    fuelCost += plan.fuelCost;
  }
  const totalCost =
    acquireCost + (settings.includeFuelCostInMargin ? fuelCost : 0);
  const netProfit = totalPayment - totalCost;

  if (netProfit < 0) {
    return { kind: "REJECT", reason: "negative net profit" };
  }

  const margin = totalPayment > 0 ? netProfit / totalPayment : 0;
  if (margin < settings.minMargin) {
    return { kind: "REJECT", reason: "margin below threshold" };
  }

  return {
    kind: "ACCEPT_FOR_FULFILL",
    projectedNetProfit: Math.round(netProfit),
    projectedCost: Math.round(totalCost),
    acquisitionPlans: plans,
  };
}
