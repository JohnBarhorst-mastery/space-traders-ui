import Link from "next/link";
import { getSystemWaypoints, getMyShips, getMyContracts } from "@/lib/dal";
import SystemMapClient from "./SystemMapClient";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointType = components["schemas"]["WaypointType"];

// ─── Overlay types (shared with SystemMapClient / SystemMap) ──────────────────

export interface ShipInfo {
  shortName: string;
  status: "DOCKED" | "IN_ORBIT" | "IN_TRANSIT";
}

export interface ContractInfo {
  tradeSymbol: string;
  remaining: number;
}

export type ShipsByWaypoint     = Record<string, ShipInfo[]>;
export type ContractsByWaypoint = Record<string, ContractInfo[]>;

// ─── Helpers ─────────────────────────────────────────────────────────────────

const TYPE_LABEL: Record<WaypointType, string> = {
  PLANET:                  "Planet",
  GAS_GIANT:               "Gas Giant",
  MOON:                    "Moon",
  ORBITAL_STATION:         "Orbital Station",
  JUMP_GATE:               "Jump Gate",
  ASTEROID_FIELD:          "Asteroid Field",
  ASTEROID:                "Asteroid",
  ENGINEERED_ASTEROID:     "Engineered Asteroid",
  ASTEROID_BASE:           "Asteroid Base",
  NEBULA:                  "Nebula",
  DEBRIS_FIELD:            "Debris Field",
  GRAVITY_WELL:            "Gravity Well",
  ARTIFICIAL_GRAVITY_WELL: "Artificial Gravity Well",
  FUEL_STATION:            "Fuel Station",
};

// ─── WaypointRow ─────────────────────────────────────────────────────────────

function TraitBadge({ name }: { name: string }) {
  return (
    <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-400 whitespace-nowrap">
      {name}
    </span>
  );
}

function WaypointRow({
  wp,
  ships,
  contracts,
}: {
  wp: Waypoint;
  ships: ShipInfo[];
  contracts: ContractInfo[];
}) {
  const traits = wp.traits.slice(0, 4);
  const extra  = wp.traits.length - traits.length;

  return (
    <div
      id={`wp-${wp.symbol}`}
      className="flex flex-col sm:flex-row sm:items-center gap-2 py-3 border-b border-zinc-800 last:border-0 scroll-mt-4"
    >
      {/* Symbol + type */}
      <div className="flex flex-col gap-0.5 sm:w-56 shrink-0">
        <span className="font-mono text-xs font-semibold text-zinc-100 tracking-wide">
          {wp.symbol}
        </span>
        <span className="font-mono text-xs text-zinc-500">
          {TYPE_LABEL[wp.type] ?? wp.type}
        </span>
      </div>

      {/* Coordinates */}
      <div className="sm:w-24 shrink-0">
        <span className="font-mono text-xs text-zinc-500">
          ({wp.x}, {wp.y})
        </span>
      </div>

      {/* Traits + overlays */}
      <div className="flex flex-wrap gap-1 flex-1">
        {traits.map((t) => (
          <TraitBadge key={t.symbol} name={t.name} />
        ))}
        {extra > 0 && (
          <span className="font-mono text-xs text-zinc-600 self-center">
            +{extra} more
          </span>
        )}
        {wp.isUnderConstruction && (
          <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-yellow-400/10 border border-yellow-400/20 text-yellow-400 whitespace-nowrap">
            Under Construction
          </span>
        )}

        {/* Ship indicator */}
        {ships.length === 1 && (
          <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-300 whitespace-nowrap">
            🚀 {ships[0].shortName}
            {ships[0].status === "IN_TRANSIT" ? " ➡️" : ""}
          </span>
        )}
        {ships.length > 1 && (
          <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-300 whitespace-nowrap">
            🚀 ×{ships.length}
          </span>
        )}

        {/* Contract delivery indicator */}
        {contracts.length > 0 && (
          <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-300 whitespace-nowrap">
            📜
          </span>
        )}

        {/* Market link — shown when the waypoint has the Marketplace trait */}
        {wp.traits.some((t) => t.symbol === "MARKETPLACE") && (
          <Link
            href={`/markets/${wp.symbol}`}
            className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-green-400/80 hover:text-green-400 hover:border-green-400/30 transition-colors whitespace-nowrap"
          >
            Market →
          </Link>
        )}
      </div>
    </div>
  );
}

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
              <WaypointRow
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
