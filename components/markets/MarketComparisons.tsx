import Link from "next/link";
import { connection } from "next/server";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getCachedWaypointsByTrait } from "@/lib/db/waypoints";
import { buildTradeRoutesForSystem } from "@/lib/markets/comparisons";
import SystemTabBar from "@/components/shared/SystemTabBar";
import type { TradeRoute } from "@/lib/markets/comparisons";
import type { components } from "@/lib/api/types";

type SupplyLevel = components["schemas"]["SupplyLevel"];
type ActivityLevel = components["schemas"]["ActivityLevel"];

// ─── Shared design tokens (mirrored from MarketView) ─────────────────────────

const SUPPLY_STYLES: Record<SupplyLevel, string> = {
  SCARCE:   "text-red-400 bg-red-400/10 border-red-400/20",
  LIMITED:  "text-yellow-400 bg-yellow-400/10 border-yellow-400/20",
  MODERATE: "text-zinc-400 bg-zinc-800 border-zinc-700/60",
  HIGH:     "text-green-400 bg-green-400/10 border-green-400/20",
  ABUNDANT: "text-green-300 bg-green-300/10 border-green-300/20",
};

const ACTIVITY_STYLES: Record<ActivityLevel, string> = {
  RESTRICTED: "text-red-400/70",
  WEAK:       "text-zinc-500",
  GROWING:    "text-blue-400",
  STRONG:     "text-green-400",
};

function SupplyBadge({ supply }: { supply: SupplyLevel }) {
  return (
    <span
      className={`font-mono text-[10px] px-1 py-0.5 rounded border whitespace-nowrap ${SUPPLY_STYLES[supply]}`}
    >
      {supply}
    </span>
  );
}

function ActivityBadge({ activity }: { activity?: ActivityLevel }) {
  if (!activity) return null;
  return (
    <span className={`font-mono text-[10px] ${ACTIVITY_STYLES[activity]}`}>
      {activity}
    </span>
  );
}

// ─── Column header ────────────────────────────────────────────────────────────

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return (
    <th
      className={[
        "font-mono text-[10px] text-green-400/60 tracking-wider font-normal pb-2 pr-4",
        right ? "text-right" : "text-left",
      ].join(" ")}
    >
      {children}
    </th>
  );
}

// ─── Table cell ───────────────────────────────────────────────────────────────

function Td({
  children,
  className = "",
  right,
}: {
  children: React.ReactNode;
  className?: string;
  right?: boolean;
}) {
  return (
    <td
      className={[
        "font-mono text-xs py-2.5 pr-4",
        right ? "text-right" : "",
        className,
      ].join(" ")}
    >
      {children}
    </td>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const QUANTITIES = [20, 40, 80] as const;

/** Net profit at a given cargo quantity. Fuel cost is a flat per-leg expense. */
function netAtQty(route: TradeRoute, qty: number): number | null {
  if (route.fuelCredits === null) return null;
  return route.unitMargin * qty - route.fuelCredits;
}

function netColor(val: number | null): string {
  if (val === null) return "text-zinc-600";
  if (val > 0) return "text-green-400";
  if (val < 0) return "text-red-400";
  return "text-zinc-500";
}

// ─── Single route row ─────────────────────────────────────────────────────────

function RouteRow({ route }: { route: TradeRoute }) {
  return (
    <tr className="border-b border-zinc-800/60 last:border-0 hover:bg-zinc-800/30 transition-colors">
      {/* Good */}
      <Td className="text-zinc-100 tracking-wide">{route.tradeSymbol}</Td>

      {/* Buy At */}
      <Td>
        <div className="flex flex-col gap-1">
          <Link
            href={`/markets/${route.buyWaypoint}`}
            className="text-zinc-300 hover:text-green-400 transition-colors truncate max-w-[160px] block"
          >
            {route.buyWaypoint}
          </Link>
          <SupplyBadge supply={route.buySupply} />
        </div>
      </Td>

      {/* Buy Price */}
      <Td right className="text-green-400">
        {route.buyPrice.toLocaleString()}
      </Td>

      {/* Sell At */}
      <Td>
        <div className="flex flex-col gap-1">
          <Link
            href={`/markets/${route.sellWaypoint}`}
            className="text-zinc-300 hover:text-blue-400 transition-colors truncate max-w-[160px] block"
          >
            {route.sellWaypoint}
          </Link>
          <ActivityBadge activity={route.sellActivity} />
        </div>
      </Td>

      {/* Sell Price */}
      <Td right className="text-blue-400">
        {route.sellPrice.toLocaleString()}
      </Td>

      {/* Distance */}
      <Td right className="text-zinc-400">
        {route.distance}
      </Td>

      {/* Fuel units */}
      <Td right className="text-zinc-400">
        {route.fuelUnits}
      </Td>

      {/* Fuel cost (credits) */}
      <Td right className="text-zinc-500">
        {route.fuelCredits !== null
          ? route.fuelCredits.toLocaleString()
          : <span className="text-zinc-700">—</span>}
      </Td>

      {/* Net profit at each quantity tier */}
      {QUANTITIES.map((qty) => {
        const net = netAtQty(route, qty);
        return (
          <Td key={qty} right className={netColor(net)}>
            {net !== null ? net.toLocaleString() : <span className="text-zinc-700">—</span>}
          </Td>
        );
      })}
    </tr>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

interface MarketComparisonsProps {
  systemFilter?: string;
}

export default async function MarketComparisons({
  systemFilter,
}: MarketComparisonsProps) {
  await connection();

  const { resetDate } = await getServerResetDate();

  // All MARKETPLACE waypoints — used to derive the system list for the tab bar
  const allMarketWaypoints = getCachedWaypointsByTrait("MARKETPLACE", resetDate);
  const allSystems = [
    ...new Set(allMarketWaypoints.map((wp) => wp.systemSymbol)),
  ].sort();

  const routes = buildTradeRoutesForSystem(systemFilter, resetDate);

  const hasFuelPrices = routes.some((r) => r.fuelCredits !== null);
  const routeCount = routes.length;

  // Base path for the system tab bar — always preserves ?tab=comparisons
  const systemTabBasePath = "/markets?tab=comparisons";

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      {/* Panel header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Trade Route Comparisons
        </span>
        <span className="font-mono text-xs text-zinc-500">
          {routeCount === 0
            ? "no routes"
            : `${routeCount} route${routeCount === 1 ? "" : "s"}`}
        </span>
      </div>

      {/* System filter tab bar */}
      <SystemTabBar
        systems={allSystems}
        activeSystem={systemFilter}
        basePath={systemTabBasePath}
      />

      {/* No data state */}
      {routes.length === 0 ? (
        <p className="font-mono text-xs text-zinc-400 leading-relaxed">
          {systemFilter
            ? `No priced market data available for ${systemFilter} — send a ship to dock at markets.`
            : "No priced market data available — send ships to dock at markets to collect pricing."}
        </p>
      ) : (
        <>
          {/* Fuel price warning */}
          {!hasFuelPrices && (
            <p className="font-mono text-[10px] text-zinc-500">
              Fuel price unknown — net profit column shows gross only.
            </p>
          )}

          {/* Routes table */}
          <div className="overflow-x-auto -mx-1 px-1">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-zinc-800">
                  <Th>Good</Th>
                  <Th>Buy At</Th>
                  <Th right>Buy</Th>
                  <Th>Sell At</Th>
                  <Th right>Sell</Th>
                  <Th right>Dist</Th>
                  <Th right>Fuel</Th>
                  <Th right>Fuel Cost</Th>
                  <Th right>Net ×20</Th>
                  <Th right>Net ×40</Th>
                  <Th right>Net ×80</Th>
                </tr>
              </thead>
              <tbody>
                {routes.map((route, i) => (
                  <RouteRow
                    key={`${route.tradeSymbol}-${route.buyWaypoint}-${route.sellWaypoint}-${i}`}
                    route={route}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {/* Footnote */}
          <p className="font-mono text-[10px] text-zinc-600 leading-relaxed">
            Fuel estimates assume CRUISE mode.
            {hasFuelPrices && ` Fuel cost uses best known system price (${routes[0]?.fuelPricePerMarketUnit?.toLocaleString() ?? "—"} cr/unit).`}
            {" "}Prices from last docked snapshot — may not reflect current market conditions.
          </p>
        </>
      )}
    </div>
  );
}
