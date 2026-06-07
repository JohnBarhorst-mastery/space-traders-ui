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

// ─── Types ────────────────────────────────────────────────────────────────────

interface AutomationShipEntry {
  shipSymbol: string;
  automationEnabled: boolean;
  role: ShipRole;
  currentTask: FleetTask | null;
  idleTicks?: number;
  idleReasonCode?: string | null;
  lastFailureMessage?: string | null;
  failureCount?: number;
  failureBackoffUntil?: number | null;
}

interface AutomationStatus {
  daemon: DaemonState;
  ships: AutomationShipEntry[];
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
  HAULER:   "text-purple-400 bg-purple-400/10 border border-purple-400/20",
  SURVEYOR: "text-cyan-400   bg-cyan-400/10   border border-cyan-400/20",
  SCOUT:    "text-teal-400   bg-teal-400/10   border border-teal-400/20",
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

      {/* Current task */}
      <span className="font-mono text-xs text-zinc-400 flex-1 truncate">
        {task ? describeTask(task) : "—"}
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

  // Map for quick lookup: shipSymbol → AutomationShipEntry
  const statusMap = new Map(status.ships.map((s) => [s.shipSymbol, s]));

  const automatedCount = allShipSymbols.filter(
    (sym) => statusMap.get(sym)?.automationEnabled
  ).length;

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
          {allShipSymbols.map((sym) => (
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
    </div>
  );
}
