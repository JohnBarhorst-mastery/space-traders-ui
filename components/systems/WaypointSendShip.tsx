"use client";

import { useState } from "react";
import { getShipRoutingOptions } from "@/lib/actions/routing";
import { ShipRow } from "@/components/markets/SendShipPanel";
import type { ShipOption } from "@/components/markets/SendShipPanel";

export type { ShipOption };

type SendShipState = {
  open: boolean;
  ships: ShipOption[] | null;
  loading: boolean;
  error: string | null;
};

// ─── Toggle button ────────────────────────────────────────────────────────────

export function SendShipToggle({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60
        text-zinc-400 hover:text-zinc-200 hover:border-zinc-600
        transition-colors whitespace-nowrap"
    >
      {open ? "▾ Send a ship" : "▸ Send a ship"}
    </button>
  );
}

// ─── Expanded panel ───────────────────────────────────────────────────────────

export function SendShipExpandedPanel({
  state,
  waypointSymbol,
}: {
  state: SendShipState;
  waypointSymbol: string;
}) {
  if (!state.open) return null;

  return (
    <div className="mt-1 pl-3 border-l-2 border-zinc-800 pb-1 flex flex-col">
      {state.loading && (
        <span className="font-mono text-xs text-zinc-500 py-2">
          Computing routes…
        </span>
      )}
      {state.error && (
        <span className="font-mono text-xs text-red-400 py-2">
          {state.error}
        </span>
      )}
      {!state.loading && state.ships !== null && state.ships.length === 0 && (
        <span className="font-mono text-xs text-zinc-500 py-2">
          No ships to send.
        </span>
      )}
      {!state.loading && state.ships !== null && state.ships.length > 0 && (
        <div className="flex flex-col">
          {state.ships.map((ship) => (
            <ShipRow
              key={ship.symbol}
              ship={ship}
              destinationWaypoint={waypointSymbol}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * Manages the send-ship accordion state for a single waypoint.
 * Returns the current state and a toggle handler.
 * Routes are fetched on first expand and cached in state for the component lifetime.
 */
export function useSendShip(waypointSymbol: string): {
  state: SendShipState;
  toggle: () => Promise<void>;
} {
  const [open, setOpen] = useState(false);
  const [ships, setShips] = useState<ShipOption[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (ships !== null) return;

    setLoading(true);
    setError(null);
    try {
      const result = await getShipRoutingOptions(waypointSymbol);
      setShips(result);
    } catch {
      setError("Failed to compute routes.");
    } finally {
      setLoading(false);
    }
  }

  return { state: { open, ships, loading, error }, toggle };
}
