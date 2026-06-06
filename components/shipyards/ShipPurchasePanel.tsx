"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { purchaseShip } from "@/lib/actions/shipyard";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";

type ShipyardShip = components["schemas"]["ShipyardShip"];
type ShipType = components["schemas"]["ShipType"];
type SupplyLevel = components["schemas"]["SupplyLevel"];
type ActivityLevel = components["schemas"]["ActivityLevel"];

// ─── Shared helpers ───────────────────────────────────────────────────────────

const SUPPLY_STYLES: Record<SupplyLevel, string> = {
  SCARCE:   "text-red-400 bg-red-400/10 border-red-400/20",
  LIMITED:  "text-yellow-400 bg-yellow-400/10 border-yellow-400/20",
  MODERATE: "text-zinc-400 bg-zinc-800 border-zinc-700/60",
  HIGH:     "text-green-400 bg-green-400/10 border-green-400/20",
  ABUNDANT: "text-green-300 bg-green-300/10 border-green-300/20",
};

const ACTIVITY_STYLES: Record<ActivityLevel, string> = {
  RESTRICTED: "text-red-400/70",
  WEAK:       "text-zinc-500",
  GROWING:    "text-blue-400",
  STRONG:     "text-green-400",
};

function Badge({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`font-mono text-xs px-1.5 py-0.5 rounded border whitespace-nowrap ${className ?? "bg-zinc-800 border-zinc-700/60 text-zinc-400"}`}
    >
      {children}
    </span>
  );
}

function StatLine({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex gap-1.5 items-baseline">
      <span className="font-mono text-xs text-zinc-600 w-28 shrink-0">{label}</span>
      <span className="font-mono text-xs text-zinc-300">{value}</span>
    </div>
  );
}

// ─── Rich ship card ───────────────────────────────────────────────────────────

function ShipCard({
  ship,
  waypointSymbol,
}: {
  ship: ShipyardShip;
  waypointSymbol: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [bought, setBought] = useState(false);

  const usedMountingPoints = ship.mounts?.length ?? 0;
  const totalMountingPoints = ship.frame.mountingPoints;
  const usedModuleSlots = (ship.modules ?? []).reduce(
    (sum, m) => sum + (m.requirements?.slots ?? 1),
    0
  );
  const totalModuleSlots = ship.frame.moduleSlots;

  // Cargo capacity is the sum of MODULE_CARGO_HOLD_* module capacities
  // (ShipyardShip has no cargo property; the actual ship does)
  const cargoCapacity = (ship.modules ?? [])
    .filter((m) => m.symbol.startsWith("MODULE_CARGO_HOLD"))
    .reduce((sum, m) => sum + (m.capacity ?? 0), 0);

  async function handleBuy() {
    if (isPending || bought) return;
    setError(undefined);
    const result = await purchaseShip(ship.type as ShipType, waypointSymbol);
    if (result.error) {
      setError(result.error);
    } else {
      setBought(true);
      startTransition(() => router.refresh());
    }
  }

  return (
    <div className="flex flex-col gap-3 py-4 border-b border-zinc-800 last:border-0 last:pb-0">
      {/* Name row */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-sm font-semibold text-zinc-100">
            {ship.name}
          </span>
          <span className="font-mono text-xs text-zinc-500">{ship.type}</span>
          {ship.description && (
            <p className="font-mono text-xs text-zinc-500 mt-0.5 max-w-lg leading-relaxed">
              {ship.description}
            </p>
          )}
        </div>

        {/* Price + buy */}
        <div className="flex flex-col items-end gap-1.5 shrink-0">
          <span className="font-mono text-base font-semibold text-green-400">
            {ship.purchasePrice.toLocaleString()} cr
          </span>
          <button
            onClick={handleBuy}
            disabled={isPending || bought}
            className="font-mono text-xs tracking-wider uppercase px-4 py-1.5 rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20"
          >
            {bought ? "Purchased" : isPending ? "Buying…" : "Buy"}
          </button>
        </div>
      </div>

      {/* Badges row */}
      <div className="flex flex-wrap gap-1.5">
        {ship.supply && (
          <Badge className={`border ${SUPPLY_STYLES[ship.supply]}`}>
            {ship.supply}
          </Badge>
        )}
        {ship.activity && (
          <span className={`font-mono text-xs ${ACTIVITY_STYLES[ship.activity]}`}>
            {ship.activity}
          </span>
        )}
      </div>

      {/* Stats grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-0.5">
        <StatLine label="Engine speed" value={ship.engine.speed} />
        <StatLine label="Fuel capacity" value={`${ship.frame.fuelCapacity} units`} />
        {cargoCapacity > 0 && (
          <StatLine label="Cargo capacity" value={`${cargoCapacity} units`} />
        )}
        <StatLine label="Crew"
          value={`${ship.crew.required} req / ${ship.crew.capacity} cap`}
        />
        <StatLine
          label="Mounts"
          value={`${usedMountingPoints} / ${totalMountingPoints} slots`}
        />
        <StatLine
          label="Modules"
          value={`${usedModuleSlots} / ${totalModuleSlots} slots`}
        />
      </div>

      {/* Installed mounts */}
      {ship.mounts && ship.mounts.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {ship.mounts.map((m) => (
            <Badge key={m.symbol}>{m.name}</Badge>
          ))}
        </div>
      )}

      {/* Installed modules */}
      {ship.modules && ship.modules.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {ship.modules.map((m) => (
            <Badge key={m.symbol} className="bg-zinc-800 border-zinc-700/60 text-zinc-500">
              {m.name}
            </Badge>
          ))}
        </div>
      )}

      {error && (
        <p className="font-mono text-xs text-red-400" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ─── Sparse row (no ship present, type only) ──────────────────────────────────

const SHIP_TYPE_DESCRIPTIONS: Partial<Record<ShipType, string>> = {
  SHIP_PROBE:               "Scout / satellite",
  SHIP_MINING_DRONE:        "Compact extractor",
  SHIP_SIPHON_DRONE:        "Gas giant harvester",
  SHIP_INTERCEPTOR:         "Fast scout",
  SHIP_LIGHT_HAULER:        "Transport",
  SHIP_COMMAND_FRIGATE:     "Command ship",
  SHIP_EXPLORER:            "Long-range explorer",
  SHIP_HEAVY_FREIGHTER:     "Heavy transport",
  SHIP_LIGHT_SHUTTLE:       "Crew transport",
  SHIP_ORE_HOUND:           "Mining specialist",
  SHIP_REFINING_FREIGHTER:  "Refinery + haul",
  SHIP_SURVEYOR:            "Survey specialist",
  SHIP_BULK_FREIGHTER:      "Bulk transport",
};

function SparseTypeRow({ type }: { type: ShipType }) {
  return (
    <div className="flex items-center gap-3 py-2 border-b border-zinc-800 last:border-0">
      <span className="font-mono text-xs text-zinc-300 w-40 shrink-0">{type}</span>
      <span className="font-mono text-xs text-zinc-600">
        {SHIP_TYPE_DESCRIPTIONS[type] ?? "—"}
      </span>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function ShipPurchasePanel({
  ships,
  shipTypes,
  waypointSymbol,
}: {
  /** Full ship objects — present only when an agent ship is at the waypoint */
  ships: ShipyardShip[] | undefined;
  /** Type list — always present */
  shipTypes: { type: ShipType }[];
  waypointSymbol: string;
}) {
  const isRich = ships && ships.length > 0;

  if (isRich) {
    return (
      <div className="flex flex-col">
        {ships.map((ship) => (
          <ShipCard key={ship.type} ship={ship} waypointSymbol={waypointSymbol} />
        ))}
      </div>
    );
  }

  // Sparse: no ship present — show type list only
  return (
    <div className="flex flex-col gap-3">
      <p className="font-mono text-xs text-zinc-500">
        Send a ship to this waypoint to see prices and full specifications.
      </p>
      <div className="flex flex-col">
        {shipTypes.map(({ type }) => (
          <SparseTypeRow key={type} type={type} />
        ))}
      </div>
    </div>
  );
}
