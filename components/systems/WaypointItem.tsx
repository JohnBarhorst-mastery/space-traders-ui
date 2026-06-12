"use client";

import Link from "next/link";
import {
  useSendShip,
  SendShipToggle,
  SendShipExpandedPanel,
} from "./WaypointSendShip";
import type { ShipsByWaypoint, ContractsByWaypoint } from "./types";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointType = components["schemas"]["WaypointType"];

const TYPE_LABEL: Record<WaypointType, string> = {
  PLANET: "Planet",
  GAS_GIANT: "Gas Giant",
  MOON: "Moon",
  ORBITAL_STATION: "Orbital Station",
  JUMP_GATE: "Jump Gate",
  ASTEROID_FIELD: "Asteroid Field",
  ASTEROID: "Asteroid",
  ENGINEERED_ASTEROID: "Engineered Asteroid",
  ASTEROID_BASE: "Asteroid Base",
  NEBULA: "Nebula",
  DEBRIS_FIELD: "Debris Field",
  GRAVITY_WELL: "Gravity Well",
  ARTIFICIAL_GRAVITY_WELL: "Artificial Gravity Well",
  FUEL_STATION: "Fuel Station",
};

function TraitBadge({ name }: { name: string }) {
  return (
    <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-400 whitespace-nowrap">
      {name}
    </span>
  );
}

/**
 * A single waypoint row with an inline "Send a ship" accordion.
 * Client component so it can own the send-ship toggle state while keeping
 * the button inline with the trait badges.
 */
export default function WaypointItem({
  wp,
  ships,
  contracts,
  isHighlighted = false,
}: {
  wp: Waypoint;
  ships: ShipsByWaypoint[string];
  contracts: ContractsByWaypoint[string];
  isHighlighted?: boolean;
}) {
  const { state, toggle } = useSendShip(wp.symbol);

  const traits = wp.traits.slice(0, 4);
  const extra = wp.traits.length - traits.length;

  return (
    <div
      id={`wp-${wp.symbol}`}
      className={`flex flex-col gap-1 py-3 border-b border-zinc-800 last:border-0 scroll-mt-4 transition-colors rounded px-1 -mx-1 ${
        isHighlighted ? "bg-zinc-800/60" : ""
      }`}
    >
      {/* ── Main row ──────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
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

        {/* Traits + overlays + send-ship toggle */}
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

          {/* Market link */}
          {wp.traits.some((t) => t.symbol === "MARKETPLACE") && (
            <Link
              href={`/markets/${wp.symbol}`}
              className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-green-400/80 hover:text-green-400 hover:border-green-400/30 transition-colors whitespace-nowrap"
            >
              Market →
            </Link>
          )}

          {/* Shipyard link */}
          {wp.traits.some((t) => t.symbol === "SHIPYARD") && (
            <Link
              href={`/shipyards/${wp.symbol}`}
              className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-blue-400/80 hover:text-blue-400 hover:border-blue-400/30 transition-colors whitespace-nowrap"
            >
              Shipyard →
            </Link>
          )}

          {/* Send-ship toggle — inline with badges */}
          <SendShipToggle open={state.open} onToggle={toggle} />
        </div>
      </div>

      {/* ── Expanded send-ship panel ───────────────────────────────────────── */}
      <SendShipExpandedPanel state={state} waypointSymbol={wp.symbol} />
    </div>
  );
}
