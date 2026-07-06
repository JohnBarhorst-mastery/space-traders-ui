/**
 * Trading strategy settings.
 *
 * Controls the trade automation system: route scoring, supplemental cargo
 * fills, probe sentinel deployment, and fleet scaling.
 */

export interface TradingSettings {
  /**
   * Minimum profit margin percentage to consider a trade route viable.
   * e.g. 20 = only trade routes with ≥20% margin between buy and sell price.
   */
  minProfitMarginPercent: number;
  /**
   * Maximum credits to allocate per single trade run.
   * null = no cap (limited only by available cargo and fleet credits).
   */
  maxCapitalPerTrade: number | null;
  /**
   * Maximum number of active trader ships purchasing goods for resale.
   * 0 = trading disabled (no ships will receive TRADE tasks).
   */
  maxTraderShips: number;
  /**
   * Enable opportunistic supplemental cargo fills.
   *
   * When true, a TRADER ship with spare cargo after buying its primary good
   * will also buy other goods available at the same market (or along the
   * route) that can be profitably sold at or near the primary destination.
   */
  supplementalCargoEnabled: boolean;
  /**
   * Maximum extra distance ratio allowed for a single detour sell stop.
   *
   * A detour is added when a supplemental good sells better at a waypoint
   * other than the primary sell market. The detour is only taken when:
   *   dist(buy→detour) + dist(detour→sell) ≤ dist(buy→sell) × (1 + maxDetourRatio)
   *
   * e.g. 0.25 = detour may add at most 25% extra distance to the route.
   */
  maxDetourRatio: number;
}

export const TRADING_DEFAULTS: TradingSettings = {
  minProfitMarginPercent: 20,
  maxCapitalPerTrade: null,
  maxTraderShips: 10,
  supplementalCargoEnabled: true,
  maxDetourRatio: 0.25,
};
