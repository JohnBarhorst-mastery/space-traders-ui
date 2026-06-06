"use client";

import { useRouter } from "next/navigation";
import { useTransition, useState } from "react";
import { sendShipToWaypoint } from "@/lib/actions/ships";
import { formatDuration } from "@/lib/nav-estimates";
import type { RouteLeg, RouteResult } from "@/lib/routing";

// ─── Types ────────────────────────────────────────────────────────────────────

export type ShipOption = {
  symbol: string;
  shortName: string;
  /** Current waypoint symbol */
  currentWaypoint: string;
  status: "IN_ORBIT" | "DOCKED" | "IN_TRANSIT";
  /** Formatted arrival string when IN_TRANSIT */
  arrivalAt?: string;
  route: RouteResult;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

const LEG_LABELS: Record<RouteLeg["legType"], string> = {
  navigate: "Navigate",
  warp: "Warp",
  jump: "Jump",
};

const LEG_COLORS: Record<RouteLeg["legType"], string> = {
  navigate: "text-green-400",
  warp: "text-blue-400",
  jump: "text-purple-400",
};

const STATUS_STYLES: Record<ShipOption["status"], string> = {
  IN_ORBIT: "text-green-400 bg-green-400/10 border-green-400/20",
  DOCKED: "text-zinc-400 bg-zinc-800 border-zinc-700",
  IN_TRANSIT: "text-yellow-400 bg-yellow-400/10 border-yellow-400/20",
};

function RouteSummary({ route }: { route: RouteResult }) {
  if (!route.viable) {
    return (
      <span className="font-mono text-xs text-red-400/70">No route found</span>
    );
  }

  const { legs } = route;

  return (
    <div className="flex flex-col gap-1">
      {/* Leg chain breadcrumb */}
      <div className="flex items-center flex-wrap gap-x-1 gap-y-0.5">
        {legs.map((leg, i) => (
          <span key={i} className="flex items-center gap-x-1">
            <span className="font-mono text-xs text-zinc-600">→</span>
            <span className={`font-mono text-xs font-medium ${LEG_COLORS[leg.legType]}`}>
              {LEG_LABELS[leg.legType]}
            </span>
            <span className="font-mono text-xs text-zinc-400 truncate max-w-[120px]" title={leg.waypointSymbol}>
              {leg.waypointSymbol.split("-").slice(1).join("-")}
            </span>
          </span>
        ))}
      </div>

      {/* Totals */}
      <div className="flex items-center gap-3">
        <span className="font-mono text-xs text-zinc-500">
          ~{formatDuration(route.totalSecs)}
        </span>
        {route.totalFuelCost > 0 && (
          <span className="font-mono text-xs text-zinc-600">
            {route.totalFuelCost} fuel
          </span>
        )}
        {legs.length > 1 && (
          <span className="font-mono text-xs text-zinc-600">
            {legs.length} legs
          </span>
        )}
      </div>
    </div>
  );
}

// ─── Single ship row ──────────────────────────────────────────────────────────

export function ShipRow({
  ship,
  destinationWaypoint,
}: {
  ship: ShipOption;
  destinationWaypoint: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const firstLeg = ship.route.legs[0];
  const canSend =
    ship.route.viable &&
    ship.status !== "IN_TRANSIT" &&
    firstLeg !== undefined;

  async function handleSend() {
    if (!firstLeg) return;
    setError(null);
    startTransition(async () => {
      const result = await sendShipToWaypoint(
        ship.symbol,
        firstLeg.waypointSymbol,
        firstLeg.legType
      );
      if (result.error) {
        setError(result.error);
      } else {
        router.refresh();
      }
    });
  }

  return (
    <div className="flex flex-col gap-2 py-3 border-b border-zinc-800 last:border-0">
      {/* Ship header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm font-medium text-zinc-100">
            {ship.shortName}
          </span>
          <span
            className={`font-mono text-xs px-1.5 py-0.5 rounded border ${STATUS_STYLES[ship.status]}`}
          >
            {ship.status.replace("_", " ")}
          </span>
        </div>

        <span className="font-mono text-xs text-zinc-500 truncate max-w-[160px]" title={ship.currentWaypoint}>
          {ship.currentWaypoint.split("-").slice(1).join("-")}
        </span>
      </div>

      {/* Route summary */}
      {ship.status === "IN_TRANSIT" ? (
        <span className="font-mono text-xs text-yellow-400/70">
          In transit{ship.arrivalAt ? ` · arrives ${ship.arrivalAt}` : ""}
        </span>
      ) : (
        <RouteSummary route={ship.route} />
      )}

      {/* Error */}
      {error && (
        <span className="font-mono text-xs text-red-400">{error}</span>
      )}

      {/* Send button */}
      {canSend && (
        <button
          onClick={handleSend}
          disabled={isPending}
          className="self-start font-mono text-xs px-3 py-1.5 rounded border
            border-green-400/30 bg-green-400/10 text-green-400
            hover:bg-green-400/20 hover:border-green-400/50
            disabled:opacity-40 disabled:cursor-not-allowed
            transition-colors"
        >
          {isPending
            ? "Sending…"
            : `${LEG_LABELS[firstLeg.legType]} → ${firstLeg.waypointSymbol.split("-").slice(1).join("-")}`}
        </button>
      )}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function SendShipPanel({
  ships,
  destinationWaypoint,
}: {
  ships: ShipOption[];
  destinationWaypoint: string;
}) {
  if (ships.length === 0) return null;

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3">
      <span className="font-mono text-xs tracking-widest uppercase text-green-400">
        Send a Ship Here
      </span>
      <div className="flex flex-col">
        {ships.map((ship) => (
          <ShipRow
            key={ship.symbol}
            ship={ship}
            destinationWaypoint={destinationWaypoint}
          />
        ))}
      </div>
    </div>
  );
}
