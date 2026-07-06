import Link from "next/link";
import { connection } from "next/server";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getCachedWaypointsByTrait } from "@/lib/db/waypoints";
import { getLatestMarketPricingSnapshotsForWaypoints } from "@/lib/db/market";
import DiscoveredWaypointCard from "@/components/shared/DiscoveredWaypointCard";
import type { KnownData } from "@/components/shared/DiscoveredWaypointCard";
import { getProbeStatusesForWaypoints } from "@/lib/probe-status";
import SystemTabBar from "@/components/shared/SystemTabBar";

interface MarketsOverviewProps {
  /** When set, only cards for this system symbol are shown. */
  systemFilter?: string;
}

export default async function MarketsOverview({ systemFilter }: MarketsOverviewProps) {
  await connection();

  const { resetDate } = await getServerResetDate();
  const discoveredMarkets = getCachedWaypointsByTrait("MARKETPLACE", resetDate);

  const marketSymbols = discoveredMarkets.map((wp) => wp.symbol);
  const [snapshotsByWaypoint, probeStatuses] = await Promise.all([
    Promise.resolve(
      getLatestMarketPricingSnapshotsForWaypoints(marketSymbols, resetDate)
    ),
    getProbeStatusesForWaypoints(marketSymbols),
  ]);

  const allCards = discoveredMarkets
    .map((wp) => {
      const snapshot = snapshotsByWaypoint.get(wp.symbol);
      const market = snapshot?.market;

      const stats = [] as Array<{ label: string; value: string }>;
      let knownData: KnownData | null = null;

      if (market) {
        stats.push({ label: "Exports", value: String(market.exports.length) });
        stats.push({ label: "Imports", value: String(market.imports.length) });
        if (market.tradeGoods) {
          stats.push({ label: "Known prices", value: String(market.tradeGoods.length) });
        }

        knownData = {
          kind: "market",
          imports: market.imports.map((item) => item.symbol),
          exports: market.exports.map((item) => item.symbol),
          exchange: market.exchange.map((item) => item.symbol),
          tradeGoods: (market.tradeGoods ?? []).map((good) => ({
            symbol: good.symbol,
            type: good.type,
            purchasePrice: good.purchasePrice,
            sellPrice: good.sellPrice,
            supply: good.supply,
            activity: good.activity,
          })),
        };
      }

      return {
        waypointSymbol: wp.symbol,
        systemSymbol: wp.systemSymbol,
        snapshotAt: snapshot?.snapshotAt ?? null,
        stats,
        knownData,
        probeStatus: probeStatuses.get(wp.symbol) ?? null,
      };
    })
    .sort((a, b) => {
      const bySystem = a.systemSymbol.localeCompare(b.systemSymbol);
      if (bySystem !== 0) return bySystem;
      return a.waypointSymbol.localeCompare(b.waypointSymbol);
    });

  // Derive unique systems for the tab bar (preserves sort order)
  const allSystems = [...new Set(allCards.map((c) => c.systemSymbol))];

  // Filter to selected system if one is active
  const visibleCards = systemFilter
    ? allCards.filter((c) => c.systemSymbol === systemFilter)
    : allCards;

  const countLabel = systemFilter
    ? `${visibleCards.length} of ${allCards.length} discovered`
    : `${allCards.length} discovered`;

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Markets
        </span>
        <span className="font-mono text-xs text-zinc-500">
          {countLabel}
        </span>
      </div>

      {/* System filter tabs — only rendered when more than one system is present */}
      <SystemTabBar
        systems={allSystems}
        activeSystem={systemFilter}
        basePath="/markets"
      />

      {visibleCards.length === 0 ? (
        <p className="font-mono text-xs text-zinc-400 leading-relaxed">
          {systemFilter
            ? `No market waypoints discovered in ${systemFilter}.`
            : "No market waypoints discovered yet. Explore systems to populate this list."}
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {visibleCards.map((card) => (
            <DiscoveredWaypointCard
              key={card.waypointSymbol}
              waypointSymbol={card.waypointSymbol}
              systemSymbol={card.systemSymbol}
              href={`/markets/${card.waypointSymbol}`}
              typeLabel="Market"
              snapshotAt={card.snapshotAt}
              stats={card.stats}
              knownData={card.knownData}
              probeStatus={card.probeStatus}
            />
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2 pt-1">
        <Link
          href="/?tab=systems"
          className="font-mono text-xs tracking-wider uppercase px-3 py-2 rounded bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700 transition-colors"
        >
          Browse Systems
        </Link>
      </div>
    </div>
  );
}
