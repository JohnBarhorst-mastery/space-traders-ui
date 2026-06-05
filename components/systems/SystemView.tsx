import { getSystemWaypoints } from "@/lib/dal";
import SystemMapClient from "./SystemMapClient";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointType = components["schemas"]["WaypointType"];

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

function TraitBadge({ name }: { name: string }) {
  return (
    <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-400 whitespace-nowrap">
      {name}
    </span>
  );
}

function WaypointRow({ wp }: { wp: Waypoint }) {
  const traits = wp.traits.slice(0, 4); // show first 4 to avoid overflow
  const extra = wp.traits.length - traits.length;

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

      {/* Traits */}
      <div className="flex flex-wrap gap-1">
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
  const { data: waypoints, meta } = await getSystemWaypoints(systemSymbol);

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
      <SystemMapClient waypoints={waypoints} />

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
              <WaypointRow key={wp.symbol} wp={wp} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
