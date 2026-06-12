"use client";

import { useState, useRef } from "react";
import SystemMap from "./SystemMap";
import WaypointItem from "./WaypointItem";
import type { components } from "@/lib/api/types";
import type { ShipsByWaypoint, ContractsByWaypoint } from "./types";

type Waypoint = components["schemas"]["Waypoint"];

export default function SystemMapClient({
  waypoints,
  shipsByWaypoint,
  contractsByWaypoint,
}: {
  waypoints: Waypoint[];
  shipsByWaypoint: ShipsByWaypoint;
  contractsByWaypoint: ContractsByWaypoint;
}) {
  const [highlighted, setHighlighted] = useState<string | null>(null);
  // Ref to the inner scrollable div so we can scroll it without touching the page.
  const listRef = useRef<HTMLDivElement>(null);

  function scrollItemIntoListView(symbol: string) {
    const container = listRef.current;
    const el = document.getElementById(`wp-${symbol}`);
    if (!container || !el) return;

    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();

    // Already fully visible — nothing to do.
    if (elRect.top >= containerRect.top && elRect.bottom <= containerRect.bottom) return;

    // Scroll only the list container so the item appears near the top with a
    // small gap. We never touch window.scrollY, so the map (and the cursor)
    // stay completely stationary.
    const offsetFromContainerTop = elRect.top - containerRect.top + container.scrollTop;
    container.scrollTo({ top: offsetFromContainerTop - 16, behavior: "smooth" });
  }

  function handleHighlight(symbol: string | null) {
    setHighlighted(symbol);
    if (symbol) scrollItemIntoListView(symbol);
  }

  return (
    <div className="flex gap-4 h-[calc(100vh-180px)] min-h-[480px]">
      {/* ── Left sidebar: waypoint list ─────────────────────────────────── */}
      <aside className="w-1/3 rounded-lg bg-zinc-900 border border-zinc-700/50 flex flex-col overflow-hidden shrink-0">
        <div className="px-5 pt-4 pb-2 shrink-0">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Waypoints
          </span>
        </div>

        <div ref={listRef} className="overflow-y-auto flex-1 px-5 pb-4">
          {waypoints.length === 0 ? (
            <p className="font-mono text-xs text-green-400/40 py-3">None found</p>
          ) : (
            waypoints.map((wp) => (
              <WaypointItem
                key={wp.symbol}
                wp={wp}
                ships={shipsByWaypoint[wp.symbol] ?? []}
                contracts={contractsByWaypoint[wp.symbol] ?? []}
                isHighlighted={highlighted === wp.symbol}
              />
            ))
          )}
        </div>
      </aside>

      {/* ── Right: interactive map ───────────────────────────────────────── */}
      <div className="flex-1 min-w-0">
        <SystemMap
          waypoints={waypoints}
          highlighted={highlighted}
          onHighlight={handleHighlight}
          shipsByWaypoint={shipsByWaypoint}
          contractsByWaypoint={contractsByWaypoint}
        />
      </div>
    </div>
  );
}
