/**
 * Contract automation settings.
 *
 * Master toggle plus fine-grained controls for the contract loop introduced
 * in the contract-automation plan (Phase 2+). When `enabled` is false the loop
 * is inert — no auto-accept, no auto-negotiate, no synthetic contract trade
 * routes, no SELL protection.
 *
 * The Phase 1 auto-fulfill bug fix runs unconditionally regardless of this
 * setting — it's a bug fix, not new functionality.
 */

export interface ContractsSettings {
  /**
   * Master toggle for the contract automation loop. When false only the
   * Phase 1 auto-fulfill bug fix runs — no accept, negotiate, buy-to-fulfill,
   * or SELL protection.
   */
  enabled: boolean;

  /**
   * When true and `enabled`, the orchestrator auto-accepts profitable offered
   * contracts. When false, humans accept manually via the UI.
   */
  autoAccept: boolean;

  /**
   * When true and `enabled`, the orchestrator asks a ship at a faction-present
   * waypoint to negotiate a new contract whenever no contract is active.
   */
  autoNegotiate: boolean;

  /**
   * When true and `enabled`, contract fulfillment is injected into the trade
   * route ranker: traders may buy goods at market X and "sell" them to a
   * contract destination waypoint at the contract's per-unit payout.
   */
  autoBuyToFulfill: boolean;

  /**
   * Minimum net-profit / total-payment ratio to accept a contract. 0.15 = 15%.
   * Applied to `(onAccepted + onFulfilled - acquisitionCost - fuelCost) / totalPayment`.
   */
  minMargin: number;

  /**
   * Reject contracts whose deadline is within this many hours from now.
   * Guards against accepting contracts we can't feasibly complete in time.
   */
  minHoursBeforeDeadline: number;

  /**
   * When true, fuel-cost estimates are subtracted from projected profit before
   * the margin check. When false, only acquisition cost is considered.
   */
  includeFuelCostInMargin: boolean;

  /**
   * Opt-in: accept unprofitable contracts anyway if the `onAccepted` upfront
   * payment is large enough — take the upfront, let the contract expire.
   * Because contracts just clear on expiration (no reputation penalty), this
   * is safe. But max-1-concurrent contract means an upfront-only slot blocks
   * new negotiations until the deadline passes.
   */
  upfrontOnlyStrategy: boolean;

  /**
   * Minimum `onAccepted` credits required to accept an unfulfillable contract
   * under the upfront-only strategy.
   */
  upfrontOnlyMinCredits: number;

  /**
   * Only accept-and-walk when the deadline is within this many hours. Prevents
   * tying up the contract slot for weeks with an unfulfillable contract just
   * for its upfront payment.
   */
  upfrontOnlyMaxDeadlineHours: number;
}

export const CONTRACTS_DEFAULTS: ContractsSettings = {
  enabled: false,
  autoAccept: true,
  autoNegotiate: true,
  autoBuyToFulfill: true,
  minMargin: 0.15,
  minHoursBeforeDeadline: 12,
  includeFuelCostInMargin: true,
  upfrontOnlyStrategy: false,
  upfrontOnlyMinCredits: 20_000,
  upfrontOnlyMaxDeadlineHours: 24,
};
