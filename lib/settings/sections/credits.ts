/**
 * Credit management settings.
 *
 * Controls spending floors, reserve requirements, and contract acceptance
 * thresholds.
 */

export interface CreditSettings {
  /**
   * Minimum credits to keep in reserve after purchasing a ship.
   * Ship purchases are blocked if they would drop the balance below this amount.
   */
  shipPurchaseCreditFloor: number;
  /**
   * Minimum credits to keep in reserve when purchasing trade goods.
   * Buy orders are capped so the balance never falls below this amount.
   */
  tradeCreditFloor: number;
  /**
   * Minimum ratio of contract total payout to the free-market sell value of
   * the required goods. 1.0 = break-even; 1.2 = require 20% premium over
   * free-market. Set lower early in a reset when contracts drive expansion.
   */
  contractProfitMultiplier: number;
}

export const CREDIT_DEFAULTS: CreditSettings = {
  shipPurchaseCreditFloor: 100_000,
  tradeCreditFloor: 10_000,
  contractProfitMultiplier: 1.0,
};
