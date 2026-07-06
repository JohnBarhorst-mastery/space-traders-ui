import Link from "next/link";
import { connection } from "next/server";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getCachedWaypointsByTrait } from "@/lib/db/waypoints";
import { getLatestShipyardPricingSnapshotsForWaypoints } from "@/lib/db/shipyard";
import ShipyardOverviewCard from "@/components/shipyards/ShipyardOverviewCard";
import { getProbeStatusesForWaypoints } from "@/lib/probe-status";
import SystemTabBar from "@/components/shared/SystemTabBar";

interface ShipyardsOverviewProps {
  /** When set, only cards for this system symbol are shown. */
  systemFilter?: string;
}

export default async function ShipyardsOverview({ systemFilter }: ShipyardsOverviewProps) {
  await connection();

  const { resetDate } = await getServerResetDate();
  const discoveredShipyards = getCachedWaypointsByTrait("SHIPYARD", resetDate);

  const shipyardSymbols = discoveredShipyards.map((wp) => wp.symbol);
  const [snapshotsByWaypoint, probeStatuses] = await Promise.all([
    Promise.resolve(
      getLatestShipyardPricingSnapshotsForWaypoints(shipyardSymbols, resetDate)
    ),
    getProbeStatusesForWaypoints(shipyardSymbols),
  ]);

  const allCards = discoveredShipyards
    .map((wp) => {
      const snapshot = snapshotsByWaypoint.get(wp.symbol);
      const shipyard = snapshot?.shipyard;

      return {
        waypointSymbol: wp.symbol,
        systemSymbol: wp.systemSymbol,
        snapshotAt: snapshot?.snapshotAt ?? null,
        ships: shipyard?.ships ?? null,
        modificationsFee: shipyard?.modificationsFee,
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
        <span className="font-mono text-xs tracking-widest uppercase text-blue-400">
          Shipyards
        </span>
        <span className="font-mono text-xs text-zinc-500">
          {countLabel}
        </span>
      </div>

      {/* System filter tabs — only rendered when more than one system is present */}
      <SystemTabBar
        systems={allSystems}
        activeSystem={systemFilter}
        basePath="/shipyards"
      />

      {visibleCards.length === 0 ? (
        <p className="font-mono text-xs text-zinc-400 leading-relaxed">
          {systemFilter
            ? `No shipyard waypoints discovered in ${systemFilter}.`
            : "No shipyard waypoints discovered yet. Explore systems to populate this list."}
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {visibleCards.map((card) => (
            <ShipyardOverviewCard
              key={card.waypointSymbol}
              waypointSymbol={card.waypointSymbol}
              systemSymbol={card.systemSymbol}
              href={`/shipyards/${card.waypointSymbol}`}
              snapshotAt={card.snapshotAt}
              ships={card.ships}
              modificationsFee={card.modificationsFee}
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
