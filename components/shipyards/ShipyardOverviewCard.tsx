"use client";

import Link from "next/link";
import RelativeTime from "@/components/shared/RelativeTime";
import type { ProbeStatus } from "@/lib/probe-status";
import type { components } from "@/lib/api/types";

type ShipyardShip = components["schemas"]["ShipyardShip"];
type SupplyLevel = components["schemas"]["SupplyLevel"];
type ActivityLevel = components["schemas"]["ActivityLevel"];

// ─── Style maps (mirrored from ShipPurchasePanel) ─────────────────────────────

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

// ─── Probe badge ──────────────────────────────────────────────────────────────

function ProbeStatusBadge({ status }: { status: ProbeStatus }) {
  if (status.navStatus === "IN_TRANSIT") {
    return (
      <div className="flex flex-col items-end gap-0.5">
        <span className="font-mono text-xs text-amber-400 bg-amber-400/10 border border-amber-400/20 px-2 py-0.5 rounded whitespace-nowrap">
          Probe in transit
        </span>
        <span className="font-mono text-[10px] text-amber-400/70 pr-0.5">
          {status.probeSymbol}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-end gap-0.5">
      <span className="font-mono text-xs text-cyan-400 bg-cyan-400/10 border border-cyan-400/20 px-2 py-0.5 rounded whitespace-nowrap">
        Probe on station
      </span>
      <span className="font-mono text-[10px] text-cyan-400/70 pr-0.5">
        {status.probeSymbol}
      </span>
    </div>
  );
}

// ─── Individual ship row ──────────────────────────────────────────────────────

function ShipRow({ ship }: { ship: ShipyardShip }) {
  return (
    <div className="flex flex-col gap-1.5 py-3 border-b border-zinc-800 last:border-0 last:pb-0 first:pt-0">
      {/* Name + price */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-0">
          <span className="font-mono text-sm font-semibold text-zinc-100">
            {ship.name}
          </span>
          <span className="font-mono text-xs text-zinc-500">{ship.type}</span>
        </div>
        <span className="font-mono text-sm font-semibold text-green-400 shrink-0">
          {ship.purchasePrice.toLocaleString()} cr
        </span>
      </div>

      {/* Supply + activity */}
      {(ship.supply || ship.activity) && (
        <div className="flex items-center gap-2 flex-wrap">
          {ship.supply && (
            <span
              className={`font-mono text-xs px-1.5 py-0.5 rounded border whitespace-nowrap ${SUPPLY_STYLES[ship.supply]}`}
            >
              {ship.supply}
            </span>
          )}
          {ship.activity && (
            <span className={`font-mono text-xs ${ACTIVITY_STYLES[ship.activity]}`}>
              {ship.activity}
            </span>
          )}
        </div>
      )}

      {/* Mounts */}
      {ship.mounts && ship.mounts.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {ship.mounts.map((m) => (
            <span
              key={m.symbol}
              className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-400 whitespace-nowrap"
            >
              {m.name}
            </span>
          ))}
        </div>
      )}

      {/* Modules */}
      {ship.modules && ship.modules.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {ship.modules.map((m) => (
            <span
              key={m.symbol}
              className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-500 whitespace-nowrap"
            >
              {m.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Main card ────────────────────────────────────────────────────────────────

export default function ShipyardOverviewCard({
  waypointSymbol,
  systemSymbol,
  href,
  snapshotAt,
  modificationsFee,
  ships,
  probeStatus,
}: {
  waypointSymbol: string;
  systemSymbol: string;
  href: string;
  snapshotAt: number | null;
  modificationsFee?: number;
  /** Full ShipyardShip list from the latest pricing snapshot — null if no snapshot yet */
  ships: ShipyardShip[] | null;
  probeStatus?: ProbeStatus | null;
}) {
  return (
    <article className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-3">
      {/* ── Header ── */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex flex-col gap-1 min-w-0">
          <span className="font-mono text-sm font-semibold text-zinc-100 tracking-wide truncate">
            {waypointSymbol}
          </span>
          <span className="font-mono text-xs text-zinc-500">
            {systemSymbol} · Shipyard
          </span>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          {probeStatus && <ProbeStatusBadge status={probeStatus} />}
          <span className="font-mono text-[10px] tracking-wider uppercase text-zinc-600">
            Last refreshed at
          </span>
          {snapshotAt === null ? (
            <span className="font-mono text-xs text-zinc-500">No pricing yet</span>
          ) : (
            <>
              <span className="font-mono text-xs text-zinc-400">
                {new Date(snapshotAt).toLocaleString()}
              </span>
              <RelativeTime timestamp={snapshotAt} />
            </>
          )}
        </div>
      </div>

      {/* ── Mod fee ── */}
      {modificationsFee !== undefined && modificationsFee > 0 && (
        <span className="font-mono text-xs text-zinc-500">
          Mod fee:{" "}
          <span className="text-zinc-300">
            {modificationsFee.toLocaleString()} cr / slot
          </span>
        </span>
      )}

      {/* ── Ships list ── */}
      <div className="flex flex-col">
        {!ships || ships.length === 0 ? (
          <p className="font-mono text-xs text-zinc-500">
            No pricing data captured yet.
          </p>
        ) : (
          ships.map((ship) => <ShipRow key={ship.type} ship={ship} />)
        )}
      </div>

      {/* ── Actions ── */}
      <div className="flex items-center gap-2 pt-1">
        <Link
          href={href}
          className="font-mono text-xs tracking-wider uppercase px-3 py-2 rounded bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700 transition-colors"
        >
          Open
        </Link>
      </div>
    </article>
  );
}
