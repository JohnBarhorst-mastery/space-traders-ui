import Link from "next/link";
import { connection } from "next/server";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getCachedWaypointsByTrait } from "@/lib/db/waypoints";
import { getLatestShipyardPricingSnapshotsForWaypoints } from "@/lib/db/shipyard";
import DiscoveredWaypointCard from "@/components/shared/DiscoveredWaypointCard";
import type { KnownData } from "@/components/shared/DiscoveredWaypointCard";
import { getProbeStatusesForWaypoints } from "@/lib/probe-status";

export default async function ShipyardsOverview() {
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

  const cards = discoveredShipyards
    .map((wp) => {
      const snapshot = snapshotsByWaypoint.get(wp.symbol);
      const shipyard = snapshot?.shipyard;

      const stats = [] as Array<{ label: string; value: string }>;
      let knownData: KnownData | null = null;

      if (shipyard) {
        stats.push({ label: "Ship types", value: String(shipyard.shipTypes.length) });
        if (shipyard.ships) {
          stats.push({ label: "Known prices", value: String(shipyard.ships.length) });
        }
        if (shipyard.modificationsFee !== undefined) {
          stats.push({
            label: "Mod fee",
            value: `${shipyard.modificationsFee.toLocaleString()} cr`,
          });
        }

        knownData = {
          kind: "shipyard",
          shipTypes: shipyard.shipTypes.map((type) => type.type),
          listings: (shipyard.ships ?? []).map((listing) => ({
            type: listing.type,
            purchasePrice: listing.purchasePrice,
            supply: listing.supply,
            activity: listing.activity,
          })),
          modificationsFee: shipyard.modificationsFee,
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

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="font-mono text-xs tracking-widest uppercase text-blue-400">
          Shipyards
        </span>
        <span className="font-mono text-xs text-zinc-500">
          {cards.length} discovered
        </span>
      </div>

      {cards.length === 0 ? (
        <p className="font-mono text-xs text-zinc-400 leading-relaxed">
          No shipyard waypoints discovered yet. Explore systems to populate this
          list.
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {cards.map((card) => (
            <DiscoveredWaypointCard
              key={card.waypointSymbol}
              waypointSymbol={card.waypointSymbol}
              systemSymbol={card.systemSymbol}
              href={`/shipyards/${card.waypointSymbol}`}
              typeLabel="Shipyard"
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
