import { getMyShips } from "@/lib/dal";
import FleetShipCard from "@/components/ships/FleetShipCard";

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
            <FleetShipCard key={ship.symbol} ship={ship} />
          ))}
        </div>
      )}
    </div>
  );
}
