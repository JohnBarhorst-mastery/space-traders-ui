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
  /**
   * Minimum milliseconds between market/shipyard scans for stationed probe
   * sentinels. After each scan the probe sleeps for this duration before
   * re-scanning. Probes are staggered across this window at deployment time
   * so the fleet does not all hit the API simultaneously.
   *
   * Default 120 000 ms (2 minutes). Minimum effective value is the tick
   * interval (~5 000 ms); lower values approach scan-every-tick behaviour.
   */
  probeScanIntervalMs: number;

  // ─── Circuit trade mode ────────────────────────────────────────────────────

  /**
   * Enable multi-stop circuit trading for large ships.
   *
   * When true, ships with cargo capacity ≥ circuitModeCargoThreshold will
   * receive multi-stop circuit routes instead of simple buy→sell routes.
   * A circuit visits several markets: buying goods at the start, selling at
   * intermediate stops while buying more, so the ship rarely runs empty.
   *
   * Falls back to simple route planning if no profitable circuit is found.
   *
   * Default: false (opt-in — enable once probes have good market coverage).
   */
  circuitModeEnabled: boolean;

  /**
   * Minimum cargo capacity (units) required to use circuit mode.
   *
   * Ships below this threshold continue to use the simple buy→sell planner.
   * Set to 60 by default so LIGHT_HAULERs (80 cargo) use circuit mode while
   * small SHUTTLE traders (40 cargo) stay on the simple path.
   */
  circuitModeCargoThreshold: number;

  /**
   * Maximum number of waypoint stops (legs) in a single circuit plan.
   *
   * Higher = potentially better cargo utilization but more planning
   * computation per tick. Recommended range: 3–6.
   * Default: 4.
   */
  maxCircuitStops: number;

  /**
   * Minimum total net profit (credits) the planner must project across the
   * full circuit before committing to circuit mode.
   *
   * If the best circuit found falls below this threshold, the planner falls
   * back to a simple buy→sell route.
   * Default: 5 000 cr.
   */
  minCircuitNetProfit: number;

  // ─── BURN flight mode ──────────────────────────────────────────────────────

  /**
   * Enable BURN flight mode for short, high-margin trade routes.
   *
   * BURN uses 2× the fuel of CRUISE but travels at 2× the speed. On routes
   * where fuel cost is a small fraction of gross profit, using BURN roughly
   * doubles the number of trips per hour and therefore credits earned.
   *
   * Routes are evaluated in both CRUISE and BURN; the flight mode that
   * produces the higher creditsPerSecond score wins the ranking.
   *
   * Gated by burnModeMaxFuelCostFraction: BURN is only considered when the
   * extra fuel spend stays below that fraction of gross profit, preventing
   * BURN from wiping out margin on fuel-heavy routes.
   *
   * Default: false (off by default — enable once you have stable fuel coverage).
   */
  burnModeEnabled: boolean;

  /**
   * Maximum fraction of gross profit that BURN round-trip fuel cost may
   * consume before BURN is skipped for that route.
   *
   * Example: 0.15 = only use BURN when BURN fuel cost < 15% of gross profit.
   * Raise toward 1.0 to allow BURN on more routes; lower toward 0 to restrict
   * it to only the most fuel-efficient routes.
   *
   * Default: 0.15.
   */
  burnModeMaxFuelCostFraction: number;
}

export const TRADING_DEFAULTS: TradingSettings = {
  minProfitMarginPercent: 20,
  maxCapitalPerTrade: null,
  maxTraderShips: 10,
  supplementalCargoEnabled: true,
  maxDetourRatio: 0.25,
  probeScanIntervalMs: 120_000,
  circuitModeEnabled: false,
  circuitModeCargoThreshold: 60,
  maxCircuitStops: 4,
  minCircuitNetProfit: 5_000,
  burnModeEnabled: false,
  burnModeMaxFuelCostFraction: 0.15,
};
