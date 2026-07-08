"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { components } from "@/lib/api/types";
import type { DaemonState, FleetTask, ShipRole } from "@/lib/automation/types";
import ShipETACountdown from "@/components/ships/ShipETACountdown";

type ActiveTab = ShipRole | "ALL";

type Ship = components["schemas"]["Ship"];
type ShipNavStatus = components["schemas"]["ShipNavStatus"];
type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];

const PAGE_SIZE = 20;

interface LiveShipEntry {
  ship: Ship;
  automationEnabled: boolean;
  automationRole: ShipRole;
  currentTask: FleetTask | null;
  teamId?: number | null;
  teamName?: string | null;
  teamType?: string | null;
  teamStatus?: string | null;
  teamMemberRole?: string | null;
  teamBaseMarketWaypoint?: string | null;
  teamBaseContractWaypoint?: string | null;
  teamPrimaryMiningWaypoint?: string | null;
  idleTicks?: number;
  idleReasonCode?: string | null;
  idleSince?: number | null;
  automationIdleReason?: string | null;
  lastFailureKey?: string | null;
  lastFailureMessage?: string | null;
  failureCount?: number;
  lastFailureAt?: number | null;
  failureBackoffUntil?: number | null;
  failureBackoffRemainingSeconds?: number;
}

interface FleetLiveResponse {
  daemon: DaemonState;
  ships: LiveShipEntry[];
  updatedAt: number;
}

export type { FleetLiveResponse };

const NAV_STATUS_STYLES: Record<ShipNavStatus, string> = {
  DOCKED: "text-green-400 bg-green-400/10 border border-green-400/20",
  IN_ORBIT: "text-blue-400 bg-blue-400/10 border border-blue-400/20",
  IN_TRANSIT: "text-yellow-400 bg-yellow-400/10 border border-yellow-400/20",
};

const FLIGHT_MODE_STYLES: Record<ShipNavFlightMode, string> = {
  DRIFT: "text-zinc-400 bg-zinc-800 border border-zinc-700",
  CRUISE: "text-cyan-400 bg-cyan-400/10 border border-cyan-400/20",
  BURN: "text-orange-400 bg-orange-400/10 border border-orange-400/20",
  STEALTH: "text-violet-400 bg-violet-400/10 border border-violet-400/20",
};

const ROLE_STYLES: Record<ShipRole, string> = {
  COMMAND: "text-amber-300 bg-amber-300/10 border border-amber-300/20",
  BEACON: "text-teal-400 bg-teal-400/10 border border-teal-400/20",
  TRADER: "text-green-400 bg-green-400/10 border border-green-400/20",
  IDLE: "text-zinc-400 bg-zinc-800 border border-zinc-700/50",
};

function describeTask(task: FleetTask): string {
  try {
    const meta = JSON.parse(task.metadata) as Record<string, string>;
    switch (task.type) {
      case "SELL":
        return `Task: SELL @ ${meta.targetMarket}`;
      case "JETTISON":
        return "Task: JETTISON cargo";
      case "ACQUIRE_PRICING_DATA":
      case "SCAN_MARKET":
        return "Task: ACQUIRE_PRICING_DATA";
      case "PURCHASE":
        return `Task: PURCHASE ${meta.shipType} @ ${meta.targetShipyard}`;
      case "DELIVER_CONTRACT":
        return `Task: DELIVER ${meta.tradeSymbol} @ ${meta.destinationWaypoint}`;
      case "REFUEL":
        return `Task: REFUEL @ ${meta.targetWaypoint}`;
      case "REPAIR":
        return `Task: REPAIR @ ${meta.targetWaypoint}`;
      default:
        return `Task: ${task.type}`;
    }
  } catch {
    return `Task: ${task.type}`;
  }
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
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[11px] text-green-400/60">{label}</span>
        <span className="font-mono text-[11px] text-zinc-300">
          {current} / {capacity}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
        <div className={`h-full rounded-full ${colorClass}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function ShipRow({ entry }: { entry: LiveShipEntry }) {
  const {
    ship,
    automationEnabled,
    automationRole,
    currentTask,
    teamName,
    teamStatus,
    teamMemberRole,
    teamBaseMarketWaypoint,
    automationIdleReason,
    idleTicks,
    failureCount,
    lastFailureMessage,
    failureBackoffRemainingSeconds,
  } = entry;
  const shortName = ship.symbol.split("-").slice(1).join("-");

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <Link
            href={`/ships/${ship.symbol}`}
            className="font-mono text-sm font-semibold text-zinc-100 hover:text-green-400 transition-colors"
          >
            {shortName}
          </Link>
          <p className="font-mono text-[11px] text-zinc-500 truncate">{ship.symbol}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          {/* Row 1 — Automation */}
          <div className="flex items-center gap-2 flex-wrap justify-end">
            <span
              className={`font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full ${
                automationEnabled
                  ? "text-green-400 bg-green-400/10 border border-green-400/20"
                  : "text-zinc-500 bg-zinc-800 border border-zinc-700"
              }`}
            >
              {automationEnabled ? "AUTO ON" : "AUTO OFF"}
            </span>
            <span
              className={`font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full ${ROLE_STYLES[automationRole]}`}
            >
              {automationRole}
            </span>
          </div>
          {/* Row 2 — Flight info */}
          <div className="flex items-center gap-2 flex-wrap justify-end">
            <span
              className={`font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full ${NAV_STATUS_STYLES[ship.nav.status]}`}
            >
              {ship.nav.status.replace(/_/g, " ")}
            </span>
            <span
              className={`font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full ${FLIGHT_MODE_STYLES[ship.nav.flightMode]}`}
            >
              {ship.nav.flightMode}
            </span>
          </div>
          {/* Row 3 — Ship identity */}
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {teamName && (
              <span className="font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full text-emerald-300 bg-emerald-300/10 border border-emerald-300/20">
                {teamName}
              </span>
            )}
            {teamStatus && (
              <span className="font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full text-cyan-300 bg-cyan-300/10 border border-cyan-300/20">
                {teamStatus}
              </span>
            )}
            <span className="font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full text-zinc-300 bg-zinc-800 border border-zinc-700/60">
              {ship.registration.role}
            </span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[11px] text-green-400/60">Task</span>
          <span className="font-mono text-xs text-zinc-300 truncate">
            {currentTask ? describeTask(currentTask) : "Task: none"}
          </span>
          {teamName && (
            <span className="block font-mono text-[11px] text-emerald-300/80 whitespace-normal break-words leading-snug">
              Team: {teamName}
              {teamMemberRole ? ` (${teamMemberRole})` : ""}
              {teamBaseMarketWaypoint ? ` | Base: ${teamBaseMarketWaypoint}` : ""}
            </span>
          )}
          {!currentTask && automationIdleReason && (
            <span className="block font-mono text-[11px] text-amber-300/80 whitespace-normal break-words leading-snug">
              Reason: {automationIdleReason}
            </span>
          )}
          {!currentTask && typeof idleTicks === "number" && idleTicks > 0 && (
            <span className="block font-mono text-[11px] text-zinc-400">
              Idle ticks: {idleTicks}
            </span>
          )}
          {!currentTask &&
            typeof failureCount === "number" &&
            failureCount > 0 &&
            lastFailureMessage && (
              <span className="block font-mono text-[11px] text-rose-300/80 whitespace-normal break-words leading-snug">
                Last failure (x{failureCount}): {lastFailureMessage}
                {typeof failureBackoffRemainingSeconds === "number" &&
                failureBackoffRemainingSeconds > 0
                  ? `; retry in ${failureBackoffRemainingSeconds}s`
                  : ""}
              </span>
            )}
        </div>
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[11px] text-green-400/60">Location</span>
          <span className="font-mono text-xs text-zinc-300 truncate">{ship.nav.waypointSymbol}</span>
          {ship.nav.status === "IN_TRANSIT" && (
            <ShipETACountdown
              variant="inline"
              arrival={ship.nav.route.arrival}
              origin={ship.nav.route.origin.symbol}
              destination={ship.nav.route.destination.symbol}
            />
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <ResourceBar
          label="Fuel"
          current={ship.fuel.current}
          capacity={ship.fuel.capacity}
          colorClass={
            ship.fuel.capacity > 0 && ship.fuel.current / ship.fuel.capacity < 0.25
              ? "bg-red-400"
              : "bg-green-400"
          }
        />
        <ResourceBar
          label="Cargo"
          current={ship.cargo.units}
          capacity={ship.cargo.capacity}
          colorClass={
            ship.cargo.capacity > 0 && ship.cargo.units / ship.cargo.capacity > 0.9
              ? "bg-yellow-400"
              : "bg-blue-400"
          }
        />
      </div>
    </div>
  );
}

// ─── Role tab active styles ───────────────────────────────────────────────────
// Filled/bold version of each role's color used when that tab is selected.
const ROLE_ACTIVE_STYLES: Record<ShipRole, string> = {
  COMMAND: "bg-amber-300 text-zinc-900 border border-amber-300",
  BEACON:  "bg-teal-400 text-zinc-900 border border-teal-400",
  TRADER:  "bg-green-400 text-zinc-900 border border-green-400",
  IDLE:    "bg-zinc-300 text-zinc-900 border border-zinc-300",
};

// Derive tab list from ROLE_STYLES so adding a new ShipRole entry there
// automatically adds a tab — no manual updates needed here.
const ROLE_TABS = Object.keys(ROLE_STYLES) as ShipRole[];

export default function FleetLivePanel({
  initialData,
}: {
  initialData: FleetLiveResponse;
}) {
  const [data, setData] = useState<FleetLiveResponse>(initialData);
  const [page, setPage] = useState(1);
  const [activeRole, setActiveRole] = useState<ActiveTab>("ALL");

  useEffect(() => {
    let mounted = true;
    const id = setInterval(async () => {
      if (!mounted) return;
      try {
        const res = await fetch("/api/fleet/live", { cache: "no-store" });
        if (!res.ok) return;
        const next = (await res.json()) as FleetLiveResponse;
        if (mounted) setData(next);
      } catch {
        // best effort polling
      }
    }, 5_000);

    return () => {
      mounted = false;
      clearInterval(id);
    };
  }, []);

  const sortedShips = useMemo(
    () => [...data.ships].sort((a, b) => a.ship.symbol.localeCompare(b.ship.symbol)),
    [data.ships]
  );

  // Per-role counts for tab badges (always based on full fleet, not filtered view)
  const roleCounts = useMemo(() => {
    const counts = {} as Record<ShipRole, number>;
    for (const role of ROLE_TABS) counts[role] = 0;
    for (const entry of sortedShips) counts[entry.automationRole] = (counts[entry.automationRole] ?? 0) + 1;
    return counts;
  }, [sortedShips]);

  const filteredShips = useMemo(
    () =>
      activeRole === "ALL"
        ? sortedShips
        : sortedShips.filter((e) => e.automationRole === activeRole),
    [sortedShips, activeRole]
  );

  // Reset to page 1 when the active tab or total fleet size changes
  useEffect(() => { setPage(1); }, [activeRole]);
  const totalShips = sortedShips.length;
  useEffect(() => { setPage(1); }, [totalShips]);

  const totalFiltered = filteredShips.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageShips = filteredShips.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const rangeStart = totalFiltered === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(safePage * PAGE_SIZE, totalFiltered);

  return (
    <div className="flex flex-col gap-4">
      {/* Header row */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Live Fleet
          </span>
          <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700/50">
            {totalShips}
          </span>
        </div>
        <span className="font-mono text-[11px] text-zinc-500">
          updated {new Date(data.updatedAt).toLocaleTimeString()}
        </span>
      </div>

      {/* Role tabs */}
      <div className="flex items-center gap-1.5 flex-wrap border-b border-zinc-700/50 pb-3">
        {/* All tab */}
        <button
          onClick={() => setActiveRole("ALL")}
          className={`font-mono text-[11px] tracking-widest uppercase px-3 py-1 rounded-full transition-colors flex items-center gap-1.5 ${
            activeRole === "ALL"
              ? "bg-zinc-100 text-zinc-900 border border-zinc-100"
              : "text-zinc-400 bg-zinc-800 border border-zinc-700/50 hover:bg-zinc-700 hover:text-zinc-200"
          }`}
        >
          All
          <span
            className={`text-[10px] px-1.5 py-0 rounded-full ${
              activeRole === "ALL" ? "bg-zinc-900/20" : "bg-zinc-700"
            }`}
          >
            {totalShips}
          </span>
        </button>

        {/* One tab per role, auto-generated from ROLE_STYLES */}
        {ROLE_TABS.map((role) => {
          const isActive = activeRole === role;
          const count = roleCounts[role];
          return (
            <button
              key={role}
              onClick={() => setActiveRole(role)}
              className={`font-mono text-[11px] tracking-widest uppercase px-3 py-1 rounded-full transition-colors flex items-center gap-1.5 ${
                isActive
                  ? ROLE_ACTIVE_STYLES[role]
                  : `${ROLE_STYLES[role]} hover:opacity-80 ${count === 0 ? "opacity-40" : ""}`
              }`}
            >
              {role}
              <span
                className={`text-[10px] px-1.5 py-0 rounded-full ${
                  isActive ? "bg-zinc-900/20" : "bg-zinc-900/40"
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Ship grid */}
      {totalFiltered === 0 ? (
        <p className="font-mono text-xs text-zinc-500 py-4 text-center">
          No ships with role {activeRole}.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {pageShips.map((entry) => (
            <ShipRow key={entry.ship.symbol} entry={entry} />
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="font-mono text-xs text-zinc-500">
            {rangeStart}–{rangeEnd} of {totalFiltered}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={safePage === 1}
              className="font-mono text-xs px-2.5 py-1 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 hover:bg-zinc-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              ← Prev
            </button>
            <span className="font-mono text-xs text-zinc-500">
              {safePage} / {totalPages}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={safePage === totalPages}
              className="font-mono text-xs px-2.5 py-1 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 hover:bg-zinc-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Next →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
