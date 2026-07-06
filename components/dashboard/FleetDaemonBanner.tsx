"use client";

import { useEffect, useState, useTransition } from "react";
import { pauseAutomation, resumeAutomation } from "@/lib/actions/automation";
import type { DaemonState } from "@/lib/automation/types";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Format a date as "Xs ago" / "Xm ago" / "Xh ago" / "—". */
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

interface DaemonStatusResponse {
  daemon: DaemonState;
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function FleetDaemonBanner({
  initialDaemonState,
}: {
  initialDaemonState: DaemonState;
}) {
  const [daemon, setDaemon] = useState<DaemonState>(initialDaemonState);
  const [isPending, startTransition] = useTransition();

  // Poll for live daemon status every 5 s.
  useEffect(() => {
    let mounted = true;
    const id = setInterval(async () => {
      if (!mounted) return;
      try {
        const res = await fetch("/api/automation/status", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as DaemonStatusResponse;
        if (mounted) setDaemon(data.daemon);
      } catch {
        // best-effort polling
      }
    }, 5_000);
    return () => {
      mounted = false;
      clearInterval(id);
    };
  }, []);

  function handlePause() {
    startTransition(async () => {
      await pauseAutomation();
      setDaemon((prev) => ({ ...prev, status: "paused" }));
    });
  }

  function handleResume() {
    startTransition(async () => {
      await resumeAutomation();
      setDaemon((prev) => ({ ...prev, status: "active" }));
    });
  }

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
    <div className="flex flex-col gap-2">
      {/* Status row */}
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
              onClick={handlePause}
              disabled={isPending}
              className="font-mono text-xs px-2.5 py-1 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 hover:bg-zinc-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isPending ? "…" : "Pause"}
            </button>
          )}
          {(daemon.status === "paused" || daemon.status === "error") && (
            <button
              onClick={handleResume}
              disabled={isPending}
              className="font-mono text-xs px-2.5 py-1 rounded bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isPending ? "…" : "Resume"}
            </button>
          )}
        </div>
      </div>

      {/* Recent error (if any) */}
      {daemon.status === "error" && daemon.recentErrors[0] && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/20 px-4 py-3">
          <p className="font-mono text-xs text-red-400 break-words">
            {daemon.recentErrors[0]}
          </p>
        </div>
      )}
    </div>
  );
}
