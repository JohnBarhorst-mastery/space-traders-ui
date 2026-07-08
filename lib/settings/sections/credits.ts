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
   * Minimum credits to keep in reserve when purchasing jump gate construction
   * materials. Material purchases are skipped if they would drop the balance
   * below this amount. Evaluated against cached snapshot prices before
   * initiating any construction supply run.
   */
  jumpGateCreditFloor: number;
  /**
   * Minimum ratio of contract total payout to the free-market sell value of
   * the required goods. 1.0 = break-even; 1.2 = require 20% premium over
   * free-market. Set lower early in a reset when contracts drive expansion.
   */
  contractProfitMultiplier: number;
  /**
   * Number of ticks to wait before retrying a primary BUY that failed because
   * credits were too low to make the route profitable. Each tick is ~5 seconds,
   * so the default of 3 = ~15 seconds. During this window other ships' SELL
   * completions can restore the credit balance before the retry fires.
   */
  lowCreditRetryTicks: number;
  /**
   * Maximum number of consecutive low-credit retries before a TRADE task
   * completes gracefully (no failure penalty). Prevents a ship from being
   * stuck indefinitely if credits genuinely cannot recover.
   */
  lowCreditMaxRetries: number;
}

export const CREDIT_DEFAULTS: CreditSettings = {
  shipPurchaseCreditFloor: 100_000,
  tradeCreditFloor: 10_000,
  jumpGateCreditFloor: 1_000_000,
  contractProfitMultiplier: 1.0,
  lowCreditRetryTicks: 3,
  lowCreditMaxRetries: 5,
};
