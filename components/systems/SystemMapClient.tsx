"use client";

import { useState } from "react";
import SystemMap from "./SystemMap";
import type { components } from "@/lib/api/types";
import type { ShipsByWaypoint, ContractsByWaypoint } from "./SystemView";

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

  function handleHighlight(symbol: string | null) {
    setHighlighted(symbol);
    if (symbol) {
      const el = document.getElementById(`wp-${symbol}`);
      el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  return (
    <SystemMap
      waypoints={waypoints}
      highlighted={highlighted}
      onHighlight={handleHighlight}
      shipsByWaypoint={shipsByWaypoint}
      contractsByWaypoint={contractsByWaypoint}
    />
  );
}
