import { getAllMyShips } from "@/lib/dal";
import FleetDaemonBanner from "@/components/dashboard/FleetDaemonBanner";
import FleetLivePanel, { type FleetLiveResponse } from "@/components/dashboard/FleetLivePanel";
import type { DaemonState } from "@/lib/automation/types";
import { ensureShipRoleDefaults } from "@/lib/db/fleet";

// ─── Daemon status fetch ──────────────────────────────────────────────────────

async function fetchDaemonStatus(): Promise<DaemonState> {
  try {
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
    const res = await fetch(`${baseUrl}/api/automation/status`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const data = await res.json() as { daemon: DaemonState };
    return data.daemon;
  } catch {
    return { status: "paused", lastTickAt: null, tickCount: 0, recentErrors: [] };
  }
}

async function fetchLiveFleetStatus(): Promise<FleetLiveResponse> {
  try {
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
    const res = await fetch(`${baseUrl}/api/fleet/live`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    return res.json();
  } catch {
    return {
      daemon: { status: "paused", lastTickAt: null, tickCount: 0, recentErrors: [] },
      ships: [],
      updatedAt: Date.now(),
    };
  }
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
  const [ships, daemonState, liveFleetStatus] = await Promise.all([
    getAllMyShips(),
    fetchDaemonStatus(),
    fetchLiveFleetStatus(),
  ]);

  ensureShipRoleDefaults(ships.map((ship) => ship.symbol));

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
          {ships.length}
        </span>
      </div>

      {/* Overview stats */}
      <div className="grid grid-cols-3 gap-4">
        <StatCard label="Total Ships" value={ships.length} />
        <StatCard label="In Transit" value={inTransit} />
        <StatCard label="Docked" value={docked} />
      </div>

      {/* Daemon status banner */}
      <FleetDaemonBanner initialDaemonState={daemonState} />

      {/* Unified live fleet feed (nav state + automation state together) */}
      <FleetLivePanel initialData={liveFleetStatus} />
    </div>
  );
}
