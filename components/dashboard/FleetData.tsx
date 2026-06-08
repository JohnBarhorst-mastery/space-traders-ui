import { getMyShips } from "@/lib/dal";
import FleetAutomationPanel from "@/components/dashboard/FleetAutomationPanel";
import FleetLivePanel from "@/components/dashboard/FleetLivePanel";
import type { DaemonState, ShipRole, FleetTask } from "@/lib/automation/types";
import type { components } from "@/lib/api/types";
import { ensureShipRoleDefaults } from "@/lib/db/fleet";

// ─── Automation status fetch ──────────────────────────────────────────────────

interface AutomationStatus {
  daemon: DaemonState;
  ships: Array<{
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
  }>;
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
    haulerCount: number;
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

interface FleetLiveStatus {
  daemon: DaemonState;
  ships: Array<{
    ship: components["schemas"]["Ship"];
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
  }>;
  updatedAt: number;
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

async function fetchLiveFleetStatus(): Promise<FleetLiveStatus> {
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
  const [{ data: ships, meta }, automationStatus, liveFleetStatus] = await Promise.all([
    getMyShips({ page: 1, limit: 20 }),
    fetchAutomationStatus(),
    fetchLiveFleetStatus(),
  ]);

  ensureShipRoleDefaults(ships.map((ship) => ship.symbol));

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

      {/* Unified live fleet feed (nav state + automation state together) */}
      <FleetLivePanel initialData={liveFleetStatus} />
    </div>
  );
}
