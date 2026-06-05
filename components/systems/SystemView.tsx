import Link from "next/link";
import { getSystemWaypoints, getMyShips, getMyContracts } from "@/lib/dal";
import SystemMapClient from "./SystemMapClient";
import WaypointItem from "./WaypointItem";
import type { ShipsByWaypoint, ContractsByWaypoint } from "./types";

export type { ShipsByWaypoint, ContractsByWaypoint };
export type { ShipInfo, ContractInfo } from "./types";

// ─── Main ─────────────────────────────────────────────────────────────────────

export default async function SystemView({
  systemSymbol,
}: {
  systemSymbol: string;
}) {
  // All three queries run in parallel.
  // getSystemWaypoints → SQLite (free after first load, no API call).
  // getMyShips / getMyContracts → 'use cache'; free if warm, otherwise 2 queued
  // API calls serialised by the rate-limit queue.
  const [
    { data: waypoints, meta },
    { data: ships },
    { data: contracts },
  ] = await Promise.all([
    getSystemWaypoints(systemSymbol),
    getMyShips(),
    getMyContracts(),
  ]);

  // ── Ship overlays ────────────────────────────────────────────────────────
  // Group ships in this system by their current/destination waypoint.
  // IN_TRANSIT ships: nav.waypointSymbol is the *destination* per the API spec,
  // so they appear at the waypoint they're heading to.
  const shipsByWaypoint: ShipsByWaypoint = {};
  for (const ship of ships) {
    if (ship.nav.systemSymbol !== systemSymbol) continue;
    const wp = ship.nav.waypointSymbol;
    const shortName = ship.symbol.split("-").slice(1).join("-");
    if (!shipsByWaypoint[wp]) shipsByWaypoint[wp] = [];
    shipsByWaypoint[wp].push({ shortName, status: ship.nav.status });
  }

  // ── Contract overlays ────────────────────────────────────────────────────
  // Group active (accepted, not fulfilled) delivery terms targeting this system.
  const contractsByWaypoint: ContractsByWaypoint = {};
  for (const contract of contracts) {
    if (!contract.accepted || contract.fulfilled) continue;
    for (const term of contract.terms.deliver ?? []) {
      if (term.unitsFulfilled >= term.unitsRequired) continue;
      if (!term.destinationSymbol.startsWith(systemSymbol + "-")) continue;
      const wp = term.destinationSymbol;
      if (!contractsByWaypoint[wp]) contractsByWaypoint[wp] = [];
      contractsByWaypoint[wp].push({
        tradeSymbol: term.tradeSymbol,
        remaining: term.unitsRequired - term.unitsFulfilled,
      });
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <div className="flex flex-col gap-1">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400/60">
            System
          </span>
          <h1 className="font-mono text-2xl font-semibold text-zinc-100 tracking-wide">
            {systemSymbol}
          </h1>
        </div>
        <span className="font-mono text-xs text-zinc-500">
          {meta.total} waypoint{meta.total !== 1 ? "s" : ""}
        </span>
      </div>

      {/* Interactive map (client component) */}
      <SystemMapClient
        waypoints={waypoints}
        shipsByWaypoint={shipsByWaypoint}
        contractsByWaypoint={contractsByWaypoint}
      />

      {/* Waypoint list */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400 block mb-4">
          Waypoints
        </span>

        {waypoints.length === 0 ? (
          <p className="font-mono text-xs text-green-400/40">None found</p>
        ) : (
          <div>
            {waypoints.map((wp) => (
              <WaypointItem
                key={wp.symbol}
                wp={wp}
                ships={shipsByWaypoint[wp.symbol] ?? []}
                contracts={contractsByWaypoint[wp.symbol] ?? []}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
