import Link from "next/link";
import { getMyShips } from "@/lib/dal";
import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];
type ShipNavStatus = components["schemas"]["ShipNavStatus"];

// ─── Helpers ────────────────────────────────────────────────────────────────

const NAV_STATUS_STYLES: Record<ShipNavStatus, string> = {
  DOCKED:     "text-green-400 bg-green-400/10 border border-green-400/20",
  IN_ORBIT:   "text-blue-400 bg-blue-400/10 border border-blue-400/20",
  IN_TRANSIT: "text-yellow-400 bg-yellow-400/10 border border-yellow-400/20",
};

const ROLE_STYLES =
  "text-zinc-300 bg-zinc-800 border border-zinc-700/60";

function Badge({
  label,
  className,
}: {
  label: string;
  className: string;
}) {
  return (
    <span
      className={`font-mono text-xs font-semibold tracking-widest uppercase px-2.5 py-0.5 rounded-full ${className}`}
    >
      {label}
    </span>
  );
}

function ResourceBar({
  label,
  current,
  capacity,
  colorClass,
}: {
  label: string;
  current: number;
  capacity: number;
  colorClass: string;
}) {
  const pct = capacity > 0 ? Math.min((current / capacity) * 100, 100) : 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="font-mono text-xs text-green-400/60">{label}</span>
        <span className="font-mono text-xs text-green-400">
          {current} / {capacity}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${colorClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function ShipCard({ ship }: { ship: Ship }) {
  const { symbol, registration, nav, fuel, cargo } = ship;

  // Derive a short display name: last segment after the last dash
  const shortName = symbol.split("-").slice(1).join("-");

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      {/* Header: callsign + role */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Callsign
          </span>
          <span className="font-mono text-sm font-semibold text-zinc-100">
            {shortName}
          </span>
        </div>
        <Badge label={registration.role} className={ROLE_STYLES} />
      </div>

      <div className="border-t border-zinc-800" />

      {/* Nav status + location */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-3">
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-green-400/60">Status</span>
          <Badge
            label={nav.status.replace("_", " ")}
            className={NAV_STATUS_STYLES[nav.status]}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-green-400/60">Location</span>
          <span className="font-mono text-xs text-zinc-300 break-all">
            {nav.waypointSymbol}
          </span>
        </div>
      </div>

      {/* Fuel + Cargo bars */}
      <div className="flex flex-col gap-3">
        <ResourceBar
          label="Fuel"
          current={fuel.current}
          capacity={fuel.capacity}
          colorClass={
            fuel.capacity > 0 && fuel.current / fuel.capacity < 0.25
              ? "bg-red-400"
              : "bg-green-400"
          }
        />
        <ResourceBar
          label="Cargo"
          current={cargo.units}
          capacity={cargo.capacity}
          colorClass={
            cargo.capacity > 0 && cargo.units / cargo.capacity > 0.9
              ? "bg-yellow-400"
              : "bg-blue-400"
          }
        />
      </div>
    </div>
  );
}

// ─── Overview stat card ──────────────────────────────────────────────────────

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-2">
      <span className="font-mono text-xs tracking-widest uppercase text-green-400">
        {label}
      </span>
      <span className="font-mono text-2xl font-semibold text-zinc-100">
        {value}
      </span>
    </div>
  );
}

// ─── Main ────────────────────────────────────────────────────────────────────

export default async function FleetData() {
  const { data: ships, meta } = await getMyShips({ page: 1, limit: 20 });

  const inTransit = ships.filter((s) => s.nav.status === "IN_TRANSIT").length;
  const docked    = ships.filter((s) => s.nav.status === "DOCKED").length;

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Fleet
        </span>
        <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700/50">
          {meta.total}
        </span>
      </div>

      {/* Overview stats */}
      <div className="grid grid-cols-3 gap-4">
        <StatCard label="Total Ships" value={meta.total} />
        <StatCard label="In Transit" value={inTransit} />
        <StatCard label="Docked" value={docked} />
      </div>

      {/* Ship cards */}
      {ships.length === 0 ? (
        <p className="font-mono text-xs text-green-400/60 py-4 px-1">
          No ships registered to this agent.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {ships.map((ship) => (
            <Link
              key={ship.symbol}
              href={`/ships/${ship.symbol}`}
              className="block rounded-lg hover:ring-1 hover:ring-green-400/30 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-400/50"
            >
              <ShipCard ship={ship} />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
