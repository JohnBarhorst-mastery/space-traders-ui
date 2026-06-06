import { getMyShips } from "@/lib/dal";
import FleetShipCard from "@/components/ships/FleetShipCard";
import FleetAutomationPanel from "@/components/dashboard/FleetAutomationPanel";
import type { DaemonState, ShipRole, FleetTask } from "@/lib/automation/types";

// ─── Automation status fetch ──────────────────────────────────────────────────

interface AutomationStatus {
  daemon: DaemonState;
  ships: Array<{
    shipSymbol: string;
    automationEnabled: boolean;
    role: ShipRole;
    currentTask: FleetTask | null;
  }>;
}

async function fetchAutomationStatus(): Promise<AutomationStatus> {
  try {
    // Use an absolute URL since this runs in a Server Component (no browser origin).
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
    const res = await fetch(`${baseUrl}/api/automation/status`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    return res.json();
  } catch {
    // Return safe defaults if the status route is unavailable during build/SSR.
    return {
      daemon: { status: "paused", lastTickAt: null, tickCount: 0, recentErrors: [] },
      ships: [],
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
  const [{ data: ships, meta }, automationStatus] = await Promise.all([
    getMyShips({ page: 1, limit: 20 }),
    fetchAutomationStatus(),
  ]);

  const inTransit = ships.filter((s) => s.nav.status === "IN_TRANSIT").length;
  const docked    = ships.filter((s) => s.nav.status === "DOCKED").length;
  const allShipSymbols = ships.map((s) => s.symbol);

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

      {/* Automation panel */}
      <FleetAutomationPanel
        allShipSymbols={allShipSymbols}
        initialStatus={automationStatus}
      />

      {/* Ship cards */}
      {ships.length === 0 ? (
        <p className="font-mono text-xs text-green-400/60 py-4 px-1">
          No ships registered to this agent.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {ships.map((ship) => (
            <FleetShipCard key={ship.symbol} ship={ship} />
          ))}
        </div>
      )}
    </div>
  );
}
