"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import type { components } from "@/lib/api/types";
import type { ShipsByWaypoint, ContractsByWaypoint } from "./types";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointType = components["schemas"]["WaypointType"];

// ─── Type colours ─────────────────────────────────────────────────────────────

const TYPE_COLOR: Record<WaypointType, string> = {
  PLANET:                  "#4ade80",
  GAS_GIANT:               "#fb923c",
  MOON:                    "#94a3b8",
  ORBITAL_STATION:         "#38bdf8",
  JUMP_GATE:               "#a78bfa",
  ASTEROID_FIELD:          "#78716c",
  ASTEROID:                "#a8a29e",
  ENGINEERED_ASTEROID:     "#facc15",
  ASTEROID_BASE:           "#f97316",
  NEBULA:                  "#818cf8",
  DEBRIS_FIELD:            "#6b7280",
  GRAVITY_WELL:            "#ec4899",
  ARTIFICIAL_GRAVITY_WELL: "#f43f5e",
  FUEL_STATION:            "#2dd4bf",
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

function dotRadius(type: WaypointType): number {
  if (type === "PLANET" || type === "GAS_GIANT") return 6;
  if (type === "JUMP_GATE" || type === "ORBITAL_STATION") return 5;
  if (type === "MOON" || type === "FUEL_STATION") return 4;
  return 3;
}

// ─── ViewBox helpers ──────────────────────────────────────────────────────────

const SIZE = 600;
const INITIAL_VB = { x: 0, y: 0, w: SIZE, h: SIZE };
const MIN_VB_SIZE = SIZE / 12; // max zoom ≈ 12×
const ZOOM_STEP = 1.25;

type VB = { x: number; y: number; w: number; h: number };

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface SystemMapProps {
  waypoints: Waypoint[];
  highlighted?: string | null;
  onHighlight?: (symbol: string | null) => void;
  shipsByWaypoint: ShipsByWaypoint;
  contractsByWaypoint: ContractsByWaypoint;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function SystemMap({
  waypoints,
  highlighted,
  onHighlight,
  shipsByWaypoint,
  contractsByWaypoint,
}: SystemMapProps) {
  const [tooltip, setTooltip] = useState<{
    wp: Waypoint;
    svgX: number;
    svgY: number;
  } | null>(null);

  // ── ViewBox (zoom / pan) state ────────────────────────────────────────────
  const [vb, setVb] = useState<VB>(INITIAL_VB);
  const svgRef = useRef<SVGSVGElement>(null);

  // Derived zoom level: 1 = full view, higher = zoomed in.
  const zoomLevel = SIZE / vb.w;
  const showLabels = zoomLevel >= 1.5;

  // ── Coordinate helpers ────────────────────────────────────────────────────
  // Map raw waypoint (x,y) → SVG logical coords in the 600×600 space.
  const PADDING = 32;
  const xs = waypoints.map((w) => w.x);
  const ys = waypoints.map((w) => w.y);
  const minX = Math.min(...xs, 0);
  const maxX = Math.max(...xs, 0);
  const minY = Math.min(...ys, 0);
  const maxY = Math.max(...ys, 0);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;

  function toSvgX(x: number) {
    return PADDING + ((x - minX) / spanX) * (SIZE - 2 * PADDING);
  }
  function toSvgY(y: number) {
    return SIZE - PADDING - ((y - minY) / spanY) * (SIZE - 2 * PADDING);
  }

  // Convert a client-space mouse event into SVG logical coords (accounting for
  // the current viewBox).
  function clientToSvg(clientX: number, clientY: number): { x: number; y: number } {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const ratioX = (clientX - rect.left) / rect.width;
    const ratioY = (clientY - rect.top) / rect.height;
    return {
      x: vb.x + ratioX * vb.w,
      y: vb.y + ratioY * vb.h,
    };
  }

  // ── Zoom ──────────────────────────────────────────────────────────────────
  // Zoom centred on a given SVG point (pivot). factor > 1 = zoom out.
  function applyZoom(factor: number, pivotX: number, pivotY: number) {
    setVb((prev) => {
      const newW = clamp(prev.w * factor, MIN_VB_SIZE, SIZE);
      const newH = clamp(prev.h * factor, MIN_VB_SIZE, SIZE);
      // Keep the pivot point visually stationary.
      const x = pivotX - (pivotX - prev.x) * (newW / prev.w);
      const y = pivotY - (pivotY - prev.y) * (newH / prev.h);
      return { x, y, w: newW, h: newH };
    });
  }

  function zoomIn() {
    applyZoom(1 / ZOOM_STEP, vb.x + vb.w / 2, vb.y + vb.h / 2);
  }
  function zoomOut() {
    applyZoom(ZOOM_STEP, vb.x + vb.w / 2, vb.y + vb.h / 2);
  }
  function resetView() {
    setVb(INITIAL_VB);
  }

  // Wheel-zoom: must be non-passive so we can preventDefault.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const { x: px, y: py } = clientToSvg(e.clientX, e.clientY);
      const factor = e.deltaY > 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      applyZoom(factor, px, py);
    }

    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vb]);

  // ── Pan ───────────────────────────────────────────────────────────────────
  const dragRef = useRef<{
    startClientX: number;
    startClientY: number;
    startVbX: number;
    startVbY: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  function handleMouseDown(e: React.MouseEvent<SVGSVGElement>) {
    // Only pan on primary button; ignore clicks on waypoint circles.
    if (e.button !== 0) return;
    dragRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startVbX: vb.x,
      startVbY: vb.y,
    };
    setIsDragging(true);
  }

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      if (!dragRef.current) return;
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const dx = ((e.clientX - dragRef.current.startClientX) / rect.width) * vb.w;
      const dy = ((e.clientY - dragRef.current.startClientY) / rect.height) * vb.h;
      setVb({
        x: dragRef.current.startVbX - dx,
        y: dragRef.current.startVbY - dy,
        w: vb.w,
        h: vb.h,
      });
    },
    [vb.w, vb.h],
  );

  function handleMouseUp() {
    dragRef.current = null;
    setIsDragging(false);
  }

  // ── Empty state ───────────────────────────────────────────────────────────
  if (waypoints.length === 0) {
    return (
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 h-full flex items-center justify-center">
        <span className="font-mono text-xs text-zinc-600 uppercase tracking-widest">
          No waypoints
        </span>
      </div>
    );
  }

  const presentTypes = Array.from(new Set(waypoints.map((w) => w.type)));

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 overflow-hidden h-full flex flex-col">
      {/* Header + zoom controls */}
      <div className="px-5 pt-4 pb-2 flex items-center justify-between shrink-0">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          System Map
        </span>
        <div className="flex items-center gap-1">
          {zoomLevel > 1.01 && (
            <span className="font-mono text-xs text-zinc-500 mr-1">
              {zoomLevel.toFixed(1)}×
            </span>
          )}
          <button
            onClick={zoomIn}
            className="font-mono text-xs px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-300 hover:text-zinc-100 hover:border-zinc-500 transition-colors"
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            onClick={zoomOut}
            className="font-mono text-xs px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-300 hover:text-zinc-100 hover:border-zinc-500 transition-colors"
            aria-label="Zoom out"
          >
            −
          </button>
          {zoomLevel > 1.01 && (
            <button
              onClick={resetView}
              className="font-mono text-xs px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors"
              aria-label="Reset view"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* SVG map */}
      <div className="relative flex-1 min-h-0">
        <svg
          ref={svgRef}
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          className={`w-full h-full bg-zinc-950 select-none ${
            isDragging ? "cursor-grabbing" : "cursor-grab"
          }`}
          aria-label="System map"
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
        >
          {/* Star at origin */}
          <circle cx={toSvgX(0)} cy={toSvgY(0)} r={8}  fill="#fef08a" opacity={0.9} />
          <circle cx={toSvgX(0)} cy={toSvgY(0)} r={14} fill="#fef08a" opacity={0.12} />

          {waypoints.map((wp) => {
            const cx    = toSvgX(wp.x);
            const cy    = toSvgY(wp.y);
            const r     = dotRadius(wp.type);
            const color = TYPE_COLOR[wp.type] ?? "#71717a";
            const isHighlighted   = highlighted === wp.symbol;
            const isTooltipTarget = tooltip?.wp.symbol === wp.symbol;
            const ships     = shipsByWaypoint[wp.symbol]     ?? [];
            const contracts = contractsByWaypoint[wp.symbol] ?? [];
            const hasShips     = ships.length > 0;
            const hasContracts = contracts.length > 0;
            const hasMarket    = wp.traits.some((t) => t.symbol === "MARKETPLACE");
            const hasShipyard  = wp.traits.some((t) => t.symbol === "SHIPYARD");

            // Short waypoint suffix for the zoom-in label, e.g. "C3" from "X1-AB12-C3".
            const shortName = wp.symbol.split("-").at(-1) ?? wp.symbol;

            return (
              <g key={wp.symbol}>
                {/* Glow ring */}
                {(isHighlighted || isTooltipTarget) && (
                  <circle
                    cx={cx} cy={cy} r={r + 5}
                    fill="none" stroke={color} strokeWidth={1.5} opacity={0.5}
                  />
                )}

                {/* Waypoint dot — also acts as the hover target */}
                <circle
                  cx={cx} cy={cy} r={r}
                  fill={color}
                  opacity={isHighlighted || isTooltipTarget ? 1 : 0.75}
                  className="transition-all"
                  style={{ cursor: "pointer" }}
                  onMouseEnter={(e) => {
                    e.stopPropagation(); // prevent triggering pan drag
                    setTooltip({ wp, svgX: cx, svgY: cy });
                    onHighlight?.(wp.symbol);
                  }}
                  onMouseLeave={() => {
                    setTooltip(null);
                    onHighlight?.(null);
                  }}
                  onMouseDown={(e) => e.stopPropagation()} // don't start pan on dot click
                />

                {/* ── Always-visible indicators ──────────────────────────── */}

                {/* 🚀 ship indicator — above the dot */}
                {hasShips && (
                  <text
                    x={cx}
                    y={cy - r - 4}
                    textAnchor="middle"
                    dominantBaseline="auto"
                    fontSize={11}
                    style={{ pointerEvents: "none", userSelect: "none" }}
                  >
                    🚀
                  </text>
                )}

                {/* 📜 contract indicator — below the dot */}
                {hasContracts && (
                  <text
                    x={cx}
                    y={cy + r + 13}
                    textAnchor="middle"
                    dominantBaseline="auto"
                    fontSize={11}
                    style={{ pointerEvents: "none", userSelect: "none" }}
                  >
                    📜
                  </text>
                )}

                {/* ── Zoom-in labels (visible at ≥1.5×) ─────────────────── */}
                {showLabels && (
                  <>
                    {/* Waypoint short name */}
                    <text
                      x={cx}
                      y={cy + r + (hasContracts ? 26 : 14)}
                      textAnchor="middle"
                      dominantBaseline="hanging"
                      fontSize={8}
                      fill="white"
                      opacity={0.7}
                      style={{ pointerEvents: "none", userSelect: "none" }}
                    >
                      {shortName}
                    </text>

                    {/* 🏪 market  ⚓ shipyard — shown side by side above the 🚀 or dot */}
                    {(hasMarket || hasShipyard) && (
                      <text
                        x={cx}
                        y={cy - r - (hasShips ? 18 : 6)}
                        textAnchor="middle"
                        dominantBaseline="auto"
                        fontSize={9}
                        style={{ pointerEvents: "none", userSelect: "none" }}
                      >
                        {hasMarket ? "🏪" : ""}
                        {hasShipyard ? "⚓" : ""}
                      </text>
                    )}
                  </>
                )}
              </g>
            );
          })}
        </svg>

        {/* Floating tooltip — positioned relative to the SVG wrapper div */}
        {tooltip && (() => {
          const ships     = shipsByWaypoint[tooltip.wp.symbol]     ?? [];
          const contracts = contractsByWaypoint[tooltip.wp.symbol] ?? [];
          return (
            <div
              className="pointer-events-none absolute z-10 bg-zinc-900 border border-zinc-700 rounded px-3 py-2 text-left shadow-xl"
              style={{
                left: `${((tooltip.svgX - vb.x) / vb.w) * 100}%`,
                top:  `${((tooltip.svgY - vb.y) / vb.h) * 100}%`,
                transform: "translate(12px, -50%)",
                maxWidth: "240px",
              }}
            >
              <p className="font-mono text-xs text-zinc-100 font-semibold truncate">
                {tooltip.wp.symbol}
              </p>
              <p className="font-mono text-xs mt-0.5" style={{ color: TYPE_COLOR[tooltip.wp.type] ?? "#71717a" }}>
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
              {ships.length > 0 && (
                <div className="mt-2 flex flex-col gap-0.5 border-t border-zinc-800 pt-2">
                  {ships.map((s, i) => (
                    <p key={i} className="font-mono text-xs text-zinc-300">
                      🚀{" "}
                      {s.shortName}
                      {" · "}
                      {s.status === "IN_TRANSIT"
                        ? "➡️ en route"
                        : s.status.toLowerCase().replace("_", " ")}
                    </p>
                  ))}
                </div>
              )}
              {contracts.length > 0 && (
                <div className="mt-2 flex flex-col gap-0.5 border-t border-zinc-800 pt-2">
                  {contracts.map((c, i) => (
                    <p key={i} className="font-mono text-xs text-zinc-300">
                      📜 {c.tradeSymbol} · {c.remaining} remaining
                    </p>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* Legend */}
      {presentTypes.length > 0 && (
        <div className="px-5 py-3 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-zinc-800 shrink-0">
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
