"use client";

import { useState } from "react";
import SystemMap from "./SystemMap";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];

/**
 * Client wrapper around SystemMap that manages highlight state
 * and (optionally) scrolls the waypoint list row into view.
 */
export default function SystemMapClient({
  waypoints,
}: {
  waypoints: Waypoint[];
}) {
  const [highlighted, setHighlighted] = useState<string | null>(null);

  function handleHighlight(symbol: string | null) {
    setHighlighted(symbol);
    if (symbol) {
      // Scroll the matching row into view (it has id="wp-{symbol}")
      const el = document.getElementById(`wp-${symbol}`);
      el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  return (
    <SystemMap
      waypoints={waypoints}
      highlighted={highlighted}
      onHighlight={handleHighlight}
    />
  );
}
