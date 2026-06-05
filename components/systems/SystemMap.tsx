"use client";

import { useState } from "react";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointType = components["schemas"]["WaypointType"];

// ─── Type colours ─────────────────────────────────────────────────────────────

const TYPE_COLOR: Record<WaypointType, string> = {
  PLANET:                  "#4ade80", // green
  GAS_GIANT:               "#fb923c", // orange
  MOON:                    "#94a3b8", // slate
  ORBITAL_STATION:         "#38bdf8", // sky
  JUMP_GATE:               "#a78bfa", // violet
  ASTEROID_FIELD:          "#78716c", // stone
  ASTEROID:                "#a8a29e", // stone light
  ENGINEERED_ASTEROID:     "#facc15", // yellow
  ASTEROID_BASE:           "#f97316", // orange
  NEBULA:                  "#818cf8", // indigo
  DEBRIS_FIELD:            "#6b7280", // gray
  GRAVITY_WELL:            "#ec4899", // pink
  ARTIFICIAL_GRAVITY_WELL: "#f43f5e", // rose
  FUEL_STATION:            "#2dd4bf", // teal
};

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

/** Radius for each dot, by type importance */
function dotRadius(type: WaypointType): number {
  if (type === "PLANET" || type === "GAS_GIANT") return 6;
  if (type === "JUMP_GATE" || type === "ORBITAL_STATION") return 5;
  if (type === "MOON" || type === "FUEL_STATION") return 4;
  return 3;
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface SystemMapProps {
  waypoints: Waypoint[];
  /** Highlight this symbol (synced with list hover/focus) */
  highlighted?: string | null;
  onHighlight?: (symbol: string | null) => void;
}

// ─── Component ───────────────────────────────────────────────────────────────

export default function SystemMap({
  waypoints,
  highlighted,
  onHighlight,
}: SystemMapProps) {
  const [tooltip, setTooltip] = useState<{
    wp: Waypoint;
    svgX: number;
    svgY: number;
  } | null>(null);

  if (waypoints.length === 0) {
    return (
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 h-64 flex items-center justify-center">
        <span className="font-mono text-xs text-zinc-600 uppercase tracking-widest">
          No waypoints
        </span>
      </div>
    );
  }

  // Normalise coordinates into [PADDING, SIZE - PADDING]
  const SIZE = 600;
  const PADDING = 32;

  const xs = waypoints.map((w) => w.x);
  const ys = waypoints.map((w) => w.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;

  function toSvgX(x: number) {
    return PADDING + ((x - minX) / spanX) * (SIZE - 2 * PADDING);
  }
  function toSvgY(y: number) {
    // SVG y-axis is inverted — flip so positive y is up
    return SIZE - PADDING - ((y - minY) / spanY) * (SIZE - 2 * PADDING);
  }

  // Unique types present in the system (for legend)
  const presentTypes = Array.from(new Set(waypoints.map((w) => w.type)));

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 overflow-hidden">
      <div className="px-5 pt-4 pb-2 flex items-center justify-between">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          System Map
        </span>
        <span className="font-mono text-xs text-zinc-500">
          {waypoints.length} waypoint{waypoints.length !== 1 ? "s" : ""}
        </span>
      </div>

      {/* SVG map */}
      <div className="relative">
        <svg
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="w-full max-h-72 bg-zinc-950"
          aria-label="System map"
        >
          {/* Star at origin */}
          <circle cx={toSvgX(0)} cy={toSvgY(0)} r={8} fill="#fef08a" opacity={0.9} />
          <circle cx={toSvgX(0)} cy={toSvgY(0)} r={14} fill="#fef08a" opacity={0.12} />

          {/* Waypoint dots */}
          {waypoints.map((wp) => {
            const cx = toSvgX(wp.x);
            const cy = toSvgY(wp.y);
            const r = dotRadius(wp.type);
            const color = TYPE_COLOR[wp.type] ?? "#71717a";
            const isHighlighted = highlighted === wp.symbol;
            const isTooltipTarget = tooltip?.wp.symbol === wp.symbol;

            return (
              <g key={wp.symbol}>
                {/* Glow ring when highlighted */}
                {(isHighlighted || isTooltipTarget) && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={r + 5}
                    fill="none"
                    stroke={color}
                    strokeWidth={1.5}
                    opacity={0.5}
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill={color}
                  opacity={isHighlighted || isTooltipTarget ? 1 : 0.75}
                  className="cursor-pointer transition-all"
                  onMouseEnter={() => {
                    setTooltip({ wp, svgX: cx, svgY: cy });
                    onHighlight?.(wp.symbol);
                  }}
                  onMouseLeave={() => {
                    setTooltip(null);
                    onHighlight?.(null);
                  }}
                />
              </g>
            );
          })}
        </svg>

        {/* Floating tooltip */}
        {tooltip && (
          <div
            className="pointer-events-none absolute z-10 bg-zinc-900 border border-zinc-700 rounded px-3 py-2 text-left shadow-xl"
            style={{
              left: `${(tooltip.svgX / SIZE) * 100}%`,
              top:  `${(tooltip.svgY / SIZE) * 100}%`,
              transform: "translate(12px, -50%)",
              maxWidth: "220px",
            }}
          >
            <p className="font-mono text-xs text-zinc-100 font-semibold truncate">
              {tooltip.wp.symbol}
            </p>
            <p
              className="font-mono text-xs mt-0.5"
              style={{ color: TYPE_COLOR[tooltip.wp.type] ?? "#71717a" }}
            >
              {TYPE_LABEL[tooltip.wp.type]}
            </p>
            <p className="font-mono text-xs text-zinc-500 mt-0.5">
              ({tooltip.wp.x}, {tooltip.wp.y})
            </p>
            {tooltip.wp.traits.length > 0 && (
              <p className="font-mono text-xs text-zinc-400 mt-1 leading-relaxed">
                {tooltip.wp.traits.map((t) => t.name).join(", ")}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Legend */}
      {presentTypes.length > 0 && (
        <div className="px-5 py-3 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-zinc-800">
          {presentTypes.map((type) => (
            <div key={type} className="flex items-center gap-1.5">
              <span
                className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                style={{ background: TYPE_COLOR[type] ?? "#71717a" }}
              />
              <span className="font-mono text-xs text-zinc-400">
                {TYPE_LABEL[type]}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
