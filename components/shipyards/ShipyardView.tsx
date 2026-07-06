import { Suspense } from "react";
import Link from "next/link";
import {
  getShipyard,
  getAllMyShips,
  getRepairCost,
  getScrapValue,
} from "@/lib/dal";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getLatestShipyardPricingSnapshot } from "@/lib/db/shipyard";
import { getProbeAssignmentForWaypoint } from "@/lib/db/probe-assignments";
import { deriveProbeStatus } from "@/lib/probe-status";
import ShipPurchasePanel from "./ShipPurchasePanel";
import ShipMaintenancePanel from "./ShipMaintenancePanel";
import ShipRoutingSection from "@/components/shared/ShipRoutingSection";
import type { components } from "@/lib/api/types";

type Shipyard = components["schemas"]["Shipyard"];
type ShipyardTransaction = components["schemas"]["ShipyardTransaction"];

// ─── Shared helpers ───────────────────────────────────────────────────────────

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-mono text-xs tracking-widest uppercase text-green-400">
      {children}
    </span>
  );
}

// ─── Recent transactions table ────────────────────────────────────────────────

function TransactionsTable({
  transactions,
}: {
  transactions: ShipyardTransaction[];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-zinc-800">
            {["Type", "Price", "Agent", "Time"].map((h) => (
              <th
                key={h}
                className="font-mono text-xs tracking-wider text-zinc-600 uppercase pb-2 pr-6 last:pr-0"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {transactions.slice(0, 10).map((tx, i) => (
            <tr key={i} className="border-b border-zinc-800/50 last:border-0">
              <td className="font-mono text-xs text-zinc-300 py-2 pr-6">
                {tx.shipType ?? tx.shipSymbol}
              </td>
              <td className="font-mono text-xs text-green-400 py-2 pr-6">
                {tx.price.toLocaleString()} cr
              </td>
              <td className="font-mono text-xs text-zinc-500 py-2 pr-6">
                {tx.agentSymbol}
              </td>
              <td className="font-mono text-xs text-zinc-600 py-2">
                {new Date(tx.timestamp).toLocaleString([], {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Routing section skeleton ─────────────────────────────────────────────────

function RoutingSkeleton() {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3 animate-pulse">
      <div className="h-3 w-24 bg-zinc-800 rounded" />
      <div className="h-px w-full bg-zinc-800" />
      {[0, 1].map((i) => (
        <div key={i} className="flex justify-between items-center">
          <div className="h-4 w-40 bg-zinc-800 rounded" />
          <div className="h-7 w-24 bg-zinc-800 rounded" />
        </div>
      ))}
    </div>
  );
}

function LastKnownListingsTable({ shipyard }: { shipyard: Shipyard }) {
  const listings = shipyard.ships ?? [];

  if (listings.length === 0) {
    return (
      <p className="font-mono text-xs text-zinc-500">
        No listing prices captured yet. Visit this shipyard with a ship present
        to capture pricing.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-zinc-800">
            {[
              "Type",
              "Price",
              "Supply",
              "Activity",
            ].map((h) => (
              <th
                key={h}
                className="font-mono text-xs tracking-wider text-zinc-600 uppercase pb-2 pr-6 last:pr-0"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {listings.map((listing) => (
            <tr
              key={`${listing.type}-${listing.purchasePrice}`}
              className="border-b border-zinc-800/50 last:border-0"
            >
              <td className="font-mono text-xs text-zinc-300 py-2 pr-6">
                {listing.type}
              </td>
              <td className="font-mono text-xs text-green-400 py-2 pr-6">
                {listing.purchasePrice.toLocaleString()} cr
              </td>
              <td className="font-mono text-xs text-zinc-500 py-2 pr-6">
                {listing.supply ?? "-"}
              </td>
              <td className="font-mono text-xs text-zinc-500 py-2">
                {listing.activity ?? "-"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Main RSC ─────────────────────────────────────────────────────────────────

export default async function ShipyardView({
  waypointSymbol,
}: {
  waypointSymbol: string;
}) {
  const systemSymbol = waypointSymbol.split("-").slice(0, 2).join("-");

  // Parallel data fetch: shipyard data + fleet list
  const [shipyard, ships, { resetDate }] = await Promise.all([
    getShipyard(waypointSymbol),
    getAllMyShips(),
    getServerResetDate(),
  ]);

  const latestPricingSnapshot = getLatestShipyardPricingSnapshot(
    waypointSymbol,
    resetDate
  );

  // Probe assigned to this waypoint (if any) and its current nav status
  const probeAssignment = getProbeAssignmentForWaypoint(waypointSymbol);
  const probeStatus = probeAssignment
    ? deriveProbeStatus(probeAssignment.probeSymbol, ships)
    : null;
  const fallbackPricingShipyard =
    (shipyard.ships?.length ?? 0) > 0
      ? shipyard
      : latestPricingSnapshot?.shipyard ?? null;
  const hasLiveListings = (shipyard.ships?.length ?? 0) > 0;
  const hasKnownListings = (fallbackPricingShipyard?.ships?.length ?? 0) > 0;
  const pricingSnapshotAt = latestPricingSnapshot?.snapshotAt ?? null;

  // Ships that are DOCKED at this exact waypoint (can use shipyard services)
  const dockedHere = ships.filter(
    (s) => s.nav.waypointSymbol === waypointSymbol && s.nav.status === "DOCKED"
  );

  // Ships that are NOT already docked at this waypoint (routing candidates)
  const remoteShips = ships.filter(
    (s) => s.nav.waypointSymbol !== waypointSymbol || s.nav.status !== "DOCKED"
  );

  // Repair cost + scrap value for each docked ship (parallel fetches)
  const maintenanceData = await Promise.all(
    dockedHere.map(async (ship) => {
      const [repair, scrap] = await Promise.allSettled([
        getRepairCost(ship.symbol),
        getScrapValue(ship.symbol),
      ]);
      return {
        ship,
        repairCost: repair.status === "fulfilled" ? repair.value.totalPrice : 0,
        scrapValue: scrap.status === "fulfilled" ? scrap.value.totalPrice : 0,
      };
    })
  );

  const isRich = shipyard.ships && shipyard.ships.length > 0;
  const modificationsFee = shipyard.modificationsFee ?? 0;

  return (
    <div className="flex flex-col gap-6">
      {/* ── Header ── */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <Link
            href={`/systems/${systemSymbol}`}
            className="font-mono text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
          >
            ← {systemSymbol}
          </Link>
          <h1 className="font-mono text-2xl font-semibold text-zinc-100 tracking-wide">
            {waypointSymbol}
          </h1>
          <span className="font-mono text-xs text-zinc-500">Shipyard</span>
          {hasKnownListings && pricingSnapshotAt !== null && (
            <span className="font-mono text-xs text-zinc-500">
              Last refreshed at {new Date(pricingSnapshotAt).toLocaleString()}
            </span>
          )}
          {!hasLiveListings && hasKnownListings && (
            <span className="font-mono text-xs text-zinc-500">
              Showing last known listing prices
            </span>
          )}
        </div>
        <div className="flex flex-col items-end gap-1.5">
          {probeStatus && (
            probeStatus.navStatus === "IN_TRANSIT" ? (
              <span className="font-mono text-xs text-amber-400 bg-amber-400/10 border border-amber-400/20 px-2 py-0.5 rounded">
                Probe in transit
              </span>
            ) : (
              <span className="font-mono text-xs text-cyan-400 bg-cyan-400/10 border border-cyan-400/20 px-2 py-0.5 rounded">
                Probe on station
              </span>
            )
          )}
          {isRich && modificationsFee > 0 && (
            <span className="font-mono text-xs text-zinc-500 text-right">
              Modification fee<br />
              <span className="text-zinc-300">
                {modificationsFee.toLocaleString()} cr / slot
              </span>
            </span>
          )}
        </div>
      </div>

      {/* ── Available Ships ── */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <SectionHeading>
          Available Ships{isRich && ` (${shipyard.ships!.length})`}
        </SectionHeading>
        <div className="h-px bg-zinc-800" />
        <ShipPurchasePanel
          ships={shipyard.ships}
          shipTypes={shipyard.shipTypes}
          waypointSymbol={waypointSymbol}
        />
      </div>

      {!hasLiveListings && hasKnownListings && fallbackPricingShipyard && (
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
          <SectionHeading>Last Known Listing Prices</SectionHeading>
          <div className="h-px bg-zinc-800" />
          <LastKnownListingsTable shipyard={fallbackPricingShipyard} />
        </div>
      )}

      {/* ── Your Ships Here ── */}
      {maintenanceData.length > 0 && (
        <div className="flex flex-col gap-4">
          <SectionHeading>Your Ships Here</SectionHeading>
          {maintenanceData.map(({ ship, repairCost, scrapValue }) => (
            <ShipMaintenancePanel
              key={ship.symbol}
              ship={ship}
              repairCost={repairCost}
              scrapValue={scrapValue}
              modificationsFee={modificationsFee}
            />
          ))}
        </div>
      )}

      {/* ── Recent Transactions ── */}
      {isRich && shipyard.transactions && shipyard.transactions.length > 0 && (
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
          <SectionHeading>Recent Transactions</SectionHeading>
          <div className="h-px bg-zinc-800" />
          <TransactionsTable transactions={shipyard.transactions} />
        </div>
      )}

      {/* ── Send Ships Here ── */}
      {remoteShips.length > 0 && (
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
          <SectionHeading>Send Ships Here</SectionHeading>
          <div className="h-px bg-zinc-800" />
          <Suspense fallback={<RoutingSkeleton />}>
            <ShipRoutingSection
              ships={remoteShips}
              waypointSymbol={waypointSymbol}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
