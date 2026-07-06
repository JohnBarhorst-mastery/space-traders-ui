"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import {
  enableShipAutomation,
  disableShipAutomation,
  enableFleetAutomation,
  disableFleetAutomation,
  pauseAutomation,
  resumeAutomation,
} from "@/lib/actions/automation";
import type { DaemonState, ShipRole, FleetTask } from "@/lib/automation/types";

const SHIP_PAGE_SIZE = 20;

// ─── Types ────────────────────────────────────────────────────────────────────

interface AutomationShipEntry {
  shipSymbol: string;
  automationEnabled: boolean;
  role: ShipRole;
  currentTask: FleetTask | null;
  teamId?: number | null;
  teamName?: string | null;
  teamType?: string | null;
  teamStatus?: string | null;
  teamMemberRole?: string | null;
  teamBaseMarketWaypoint?: string | null;
  teamBaseContractWaypoint?: string | null;
  teamPrimaryMiningWaypoint?: string | null;
  teamIsFull?: boolean | null;
  idleTicks?: number;
  idleReasonCode?: string | null;
  lastFailureMessage?: string | null;
  failureCount?: number;
  failureBackoffUntil?: number | null;
}

interface AutomationStatus {
  daemon: DaemonState;
  ships: AutomationShipEntry[];
  teamSummaries?: Array<{
    teamId: number;
    teamName: string;
    teamType: string;
    teamStatus: string;
    systemSymbol: string;
    teamBaseMarketWaypoint: string;
    teamPrimaryMiningWaypoint: string;
    producersPerTeamTarget: number;
    producerCount: number;
    automatedProducerCount?: number;
    haulerCount: number;
    automatedHaulerCount?: number;
    missingProducers: number;
    missingHauler: boolean;
    isFull: boolean;
  }>;
  teamCapacity?: {
    totalTeams: number;
    fullTeams: number;
    fillingTeams: number;
  };
}

interface Props {
  /** All ship symbols from the fleet — including ships not yet automated. */
  allShipSymbols: string[];
  /** Initial status from server-side fetch (avoids blank flash on first render). */
  initialStatus: AutomationStatus;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Format a task type + metadata into a readable one-liner. */
function describeTask(task: FleetTask): string {
  try {
    const meta = JSON.parse(task.metadata) as Record<string, string>;
    switch (task.type) {
      case "MINE":
        return `Mining ${meta.depositSymbol ?? "any"} at ${meta.targetWaypoint}`;
      case "SELL":
        return `Selling at ${meta.targetMarket}`;
      case "JETTISON":
        return "Jettisoning unsellable cargo";
      case "HAUL":
        return `Hauling ${meta.miningWaypoint} -> ${meta.sellMarket}`;
      case "SIPHON":
        return `Siphoning ${meta.depositSymbol ?? "any"} at ${meta.targetWaypoint}`;
      case "ACQUIRE_PRICING_DATA":
      case "SCAN_MARKET":
        return "Acquiring pricing data";
      case "DELIVER_CONTRACT":
        return `Delivering ${meta.tradeSymbol} to ${meta.destinationWaypoint}`;
      case "REFUEL":
        return `Refueling at ${meta.targetWaypoint}`;
      case "REPAIR":
        return `Repairing at ${meta.targetWaypoint}`;
      default:
        return task.type;
    }
  } catch {
    return task.type;
  }
}

/** Format ms-since-epoch as "Xs ago" / "Xm ago" / "—". */
function formatAgo(date: Date | string | null): string {
  if (!date) return "—";
  const ms = Date.now() - new Date(date).getTime();
  if (ms < 0) return "just now";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function DaemonBanner({
  daemon,
  onPause,
  onResume,
  pending,
}: {
  daemon: DaemonState;
  onPause: () => void;
  onResume: () => void;
  pending: boolean;
}) {
  const dotColor =
    daemon.status === "active"
      ? "bg-green-400"
      : daemon.status === "paused"
      ? "bg-yellow-400"
      : "bg-red-400";

  const label =
    daemon.status === "active"
      ? `Active — tick #${daemon.tickCount}, last tick ${formatAgo(daemon.lastTickAt)}`
      : daemon.status === "paused"
      ? "Paused"
      : `Error — ${daemon.recentErrors[0] ?? "unknown"}`;

  return (
    <div className="flex items-center justify-between gap-4 rounded-lg bg-zinc-900 border border-zinc-700/50 px-4 py-3">
      <div className="flex items-center gap-3 min-w-0">
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${dotColor} ${
            daemon.status === "active" ? "animate-pulse" : ""
          }`}
        />
        <span className="font-mono text-xs text-zinc-300 truncate">{label}</span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {daemon.status === "active" && (
          <button
            onClick={onPause}
            disabled={pending}
            className="font-mono text-xs px-2.5 py-1 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 hover:bg-zinc-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {pending ? "…" : "Pause"}
          </button>
        )}
        {(daemon.status === "paused" || daemon.status === "error") && (
          <button
            onClick={onResume}
            disabled={pending}
            className="font-mono text-xs px-2.5 py-1 rounded bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {pending ? "…" : "Resume"}
          </button>
        )}
      </div>
    </div>
  );
}

const ROLE_STYLES: Record<ShipRole, string> = {
  COMMAND:  "text-amber-300  bg-amber-300/10  border border-amber-300/20",
  MINER:    "text-blue-400   bg-blue-400/10   border border-blue-400/20",
  SIPHONER: "text-indigo-400 bg-indigo-400/10 border border-indigo-400/20",
  HAULER:   "text-purple-400 bg-purple-400/10 border border-purple-400/20",
  SURVEYOR: "text-cyan-400   bg-cyan-400/10   border border-cyan-400/20",
  SCOUT:    "text-teal-400   bg-teal-400/10   border border-teal-400/20",
  TRADER:   "text-green-400  bg-green-400/10  border border-green-400/20",
  IDLE:     "text-zinc-400   bg-zinc-800      border border-zinc-700/50",
};

function ShipAutomationRow({
  shipSymbol,
  entry,
  onToggle,
  togglePending,
}: {
  shipSymbol: string;
  entry: AutomationShipEntry | undefined;
  onToggle: (symbol: string, enabled: boolean) => void;
  togglePending: boolean;
}) {
  const enabled = entry?.automationEnabled ?? false;
  const role = entry?.role ?? "IDLE";
  const task = entry?.currentTask ?? null;
  const shortName = shipSymbol.split("-").slice(1).join("-");
  const teamName = entry?.teamName ?? null;
  const teamStatus = entry?.teamStatus ?? null;
  const teamMemberRole = entry?.teamMemberRole ?? null;
  const teamBase = entry?.teamBaseMarketWaypoint ?? null;
  const teamIsFull = entry?.teamIsFull ?? null;

  return (
    <div className="flex items-center gap-3 px-4 py-3 rounded-lg bg-zinc-900 border border-zinc-700/50">
      {/* Ship name */}
      <span className="font-mono text-xs text-zinc-200 w-24 shrink-0">
        {shortName}
      </span>

      {/* Role badge */}
      <span
        className={`font-mono text-xs font-semibold tracking-widest uppercase px-2 py-0.5 rounded-full w-20 text-center shrink-0 ${ROLE_STYLES[role]}`}
      >
        {role}
      </span>

      {teamName && (
        <span className="font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full text-emerald-300 bg-emerald-300/10 border border-emerald-300/20 shrink-0">
          {teamName}
        </span>
      )}

      {teamStatus && (
        <span className="font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full text-cyan-300 bg-cyan-300/10 border border-cyan-300/20 shrink-0">
          {teamStatus}
        </span>
      )}

      {teamName && teamIsFull !== null && (
        <span
          className={`font-mono text-[10px] tracking-widest uppercase px-2 py-0.5 rounded-full shrink-0 ${
            teamIsFull
              ? "text-emerald-300 bg-emerald-300/10 border border-emerald-300/20"
              : "text-amber-300 bg-amber-300/10 border border-amber-300/20"
          }`}
        >
          {teamIsFull ? "TEAM FULL" : "TEAM FILLING"}
        </span>
      )}

      {/* Current task */}
      <span className="font-mono text-xs text-zinc-400 flex-1 truncate">
        {task ? describeTask(task) : "—"}
        {teamName && teamBase
          ? ` | ${teamMemberRole ?? "MEMBER"} @ ${teamBase}`
          : ""}
      </span>

      {/* Task status badge */}
      {task && (
        <span className="font-mono text-xs text-zinc-500 shrink-0">
          {task.status}
        </span>
      )}

      {/* Automation toggle */}
      <button
        onClick={() => onToggle(shipSymbol, !enabled)}
        disabled={togglePending}
        className={`font-mono text-xs px-2.5 py-1 rounded border transition-all shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${
          enabled
            ? "text-green-400 bg-green-400/10 border-green-400/30 hover:bg-green-400/20"
            : "text-zinc-400 bg-zinc-800 border-zinc-700 hover:bg-zinc-700"
        }`}
      >
        {enabled ? "Enabled" : "Disabled"}
      </button>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function FleetAutomationPanel({
  allShipSymbols,
  initialStatus,
}: Props) {
  const [status, setStatus] = useState<AutomationStatus>(initialStatus);
  const [daemonPending, startDaemonTransition] = useTransition();
  const [togglePending, setTogglePending] = useState<string | null>(null);
  const [fleetActionPending, startFleetTransition] = useTransition();
  const [shipPage, setShipPage] = useState(1);

  // Map for quick lookup: shipSymbol → AutomationShipEntry
  const statusMap = new Map(status.ships.map((s) => [s.shipSymbol, s]));

  const automatedCount = allShipSymbols.filter(
    (sym) => statusMap.get(sym)?.automationEnabled
  ).length;
  const teamCapacity = status.teamCapacity;
  const teamSummaries = status.teamSummaries ?? [];

  // Pagination for ship rows
  const totalShipPages = Math.max(1, Math.ceil(allShipSymbols.length / SHIP_PAGE_SIZE));
  const safeShipPage = Math.min(shipPage, totalShipPages);
  const pageSymbols = allShipSymbols.slice(
    (safeShipPage - 1) * SHIP_PAGE_SIZE,
    safeShipPage * SHIP_PAGE_SIZE
  );
  const shipRangeStart = allShipSymbols.length === 0 ? 0 : (safeShipPage - 1) * SHIP_PAGE_SIZE + 1;
  const shipRangeEnd = Math.min(safeShipPage * SHIP_PAGE_SIZE, allShipSymbols.length);

  // ── Polling ───────────────────────────────────────────────────────────────
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    const id = setInterval(async () => {
      if (!mountedRef.current) return;
      try {
        const res = await fetch("/api/automation/status");
        if (!res.ok) return;
        const data = (await res.json()) as AutomationStatus;
        if (mountedRef.current) setStatus(data);
      } catch {
        // Network error — silently skip; will retry next interval.
      }
    }, 5_000);
    return () => {
      mountedRef.current = false;
      clearInterval(id);
    };
  }, []);

  // ── Daemon control ────────────────────────────────────────────────────────
  function handlePause() {
    startDaemonTransition(async () => {
      await pauseAutomation();
      // Optimistic local update
      setStatus((prev) => ({
        ...prev,
        daemon: { ...prev.daemon, status: "paused" },
      }));
    });
  }

  function handleResume() {
    startDaemonTransition(async () => {
      await resumeAutomation();
      setStatus((prev) => ({
        ...prev,
        daemon: { ...prev.daemon, status: "active" },
      }));
    });
  }

  // ── Fleet-wide enable / disable ───────────────────────────────────────────
  function handleEnableAll() {
    startFleetTransition(async () => {
      await enableFleetAutomation(allShipSymbols);
      // Refresh full status from server after action completes.
      const res = await fetch("/api/automation/status");
      if (res.ok) setStatus(await res.json());
    });
  }

  function handleDisableAll() {
    startFleetTransition(async () => {
      await disableFleetAutomation();
      const res = await fetch("/api/automation/status");
      if (res.ok) setStatus(await res.json());
    });
  }

  // ── Per-ship toggle ───────────────────────────────────────────────────────
  async function handleToggle(shipSymbol: string, enable: boolean) {
    setTogglePending(shipSymbol);
    try {
      if (enable) {
        await enableShipAutomation(shipSymbol);
      } else {
        await disableShipAutomation(shipSymbol);
      }
      const res = await fetch("/api/automation/status");
      if (res.ok) setStatus(await res.json());
    } finally {
      setTogglePending(null);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col gap-3">
      {/* ── Section header ───────────────────────────────────────────── */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Automation
          </span>
          <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700/50">
            {automatedCount} / {allShipSymbols.length}
          </span>
        </div>

        {/* Fleet-wide actions */}
        <div className="flex gap-2">
          <button
            onClick={handleEnableAll}
            disabled={fleetActionPending}
            className="font-mono text-xs px-2.5 py-1 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 hover:bg-zinc-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {fleetActionPending ? "…" : "Enable all"}
          </button>
          <button
            onClick={handleDisableAll}
            disabled={fleetActionPending}
            className="font-mono text-xs px-2.5 py-1 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 hover:bg-zinc-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {fleetActionPending ? "…" : "Disable all"}
          </button>
        </div>
      </div>

      {/* ── Daemon banner ─────────────────────────────────────────────── */}
      <DaemonBanner
        daemon={status.daemon}
        onPause={handlePause}
        onResume={handleResume}
        pending={daemonPending}
      />

      {teamCapacity && (
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 px-4 py-3 flex flex-wrap items-center gap-3">
          <span className="font-mono text-[11px] tracking-widest uppercase text-green-400">
            Team Capacity
          </span>
          <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700/50">
            Total {teamCapacity.totalTeams}
          </span>
          <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-emerald-300/10 text-emerald-300 border border-emerald-300/20">
            Full {teamCapacity.fullTeams}
          </span>
          <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-amber-300/10 text-amber-300 border border-amber-300/20">
            Filling {teamCapacity.fillingTeams}
          </span>
        </div>
      )}

      {teamSummaries.length > 0 && (
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 px-4 py-3">
          <div className="flex flex-col gap-2">
            {teamSummaries.map((team) => {
              const producerPlural = team.teamType === "SIPHON" ? "siphoners" : "miners";
              const producerSingular = team.teamType === "SIPHON" ? "siphoner" : "miner";

              return (
                <div
                  key={team.teamId}
                  className="flex flex-wrap items-center gap-2 font-mono text-[11px]"
                >
                  <span className="text-zinc-200">{team.teamName}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full border tracking-widest uppercase ${
                      team.isFull
                        ? "text-emerald-300 bg-emerald-300/10 border-emerald-300/20"
                        : "text-amber-300 bg-amber-300/10 border-amber-300/20"
                    }`}
                  >
                    {team.isFull ? "FULL" : "FILLING"}
                  </span>
                  <span className="text-zinc-400">
                    {producerPlural} {team.producerCount}/{team.producersPerTeamTarget}
                  </span>
                  <span className="text-zinc-500">
                    automated {team.automatedProducerCount ?? 0}/{team.producerCount}
                  </span>
                  <span className="text-zinc-400">haulers {team.haulerCount}/1</span>
                  <span className="text-zinc-500">
                    automated {(team.automatedHaulerCount ?? 0)}/{team.haulerCount}
                  </span>
                  {!team.isFull && (
                    <span className="text-amber-300/80">
                      missing:{" "}
                      {team.missingProducers > 0
                        ? `${team.missingProducers} ${producerSingular}`
                        : ""}
                      {team.missingProducers > 0 && team.missingHauler ? ", " : ""}
                      {team.missingHauler ? "1 hauler" : ""}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Recent errors (collapsed after first item) ─────────────────── */}
      {status.daemon.recentErrors.length > 0 && (
        <div className="rounded-lg bg-red-900/10 border border-red-400/20 px-4 py-3">
          <p className="font-mono text-xs text-red-400/80 truncate">
            {status.daemon.recentErrors[0]}
          </p>
        </div>
      )}

      {/* ── Per-ship rows ─────────────────────────────────────────────── */}
      {allShipSymbols.length === 0 ? (
        <p className="font-mono text-xs text-green-400/40 py-2">
          No ships registered.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {pageSymbols.map((sym) => (
            <ShipAutomationRow
              key={sym}
              shipSymbol={sym}
              entry={statusMap.get(sym)}
              onToggle={handleToggle}
              togglePending={togglePending === sym}
            />
          ))}
        </div>
      )}

      {totalShipPages > 1 && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="font-mono text-xs text-zinc-500">
            {shipRangeStart}–{shipRangeEnd} of {allShipSymbols.length}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShipPage((p) => Math.max(1, p - 1))}
              disabled={safeShipPage === 1}
              className="font-mono text-xs px-2.5 py-1 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 hover:bg-zinc-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              ← Prev
            </button>
            <span className="font-mono text-xs text-zinc-500">
              {safeShipPage} / {totalShipPages}
            </span>
            <button
              onClick={() => setShipPage((p) => Math.min(totalShipPages, p + 1))}
              disabled={safeShipPage === totalShipPages}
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
