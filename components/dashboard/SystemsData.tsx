import Link from "next/link";
import { getMyAgent, getMyShips } from "@/lib/dal";

/**
 * Extracts the system symbol from a waypoint symbol.
 * e.g. "X1-AB12-A1" → "X1-AB12"
 */
function waypointToSystem(waypointSymbol: string): string {
  const parts = waypointSymbol.split("-");
  return parts.slice(0, 2).join("-");
}

interface SystemEntry {
  symbol: string;
  isHQ: boolean;
  shipCount: number;
}

export default async function SystemsData() {
  const [agent, { data: ships }] = await Promise.all([
    getMyAgent(),
    getMyShips(),
  ]);

  const hqSystem = waypointToSystem(agent.headquarters);

  // Build a map of systemSymbol → ship count
  const systemShipCounts = new Map<string, number>();
  for (const ship of ships) {
    const sym = ship.nav.systemSymbol;
    systemShipCounts.set(sym, (systemShipCounts.get(sym) ?? 0) + 1);
  }

  // Always include HQ even if no ships are there right now
  if (!systemShipCounts.has(hqSystem)) {
    systemShipCounts.set(hqSystem, 0);
  }

  // Sort: HQ first, then by ship count desc, then alphabetical
  const systems: SystemEntry[] = Array.from(systemShipCounts.entries())
    .map(([symbol, shipCount]) => ({ symbol, isHQ: symbol === hqSystem, shipCount }))
    .sort((a, b) => {
      if (a.isHQ !== b.isHQ) return a.isHQ ? -1 : 1;
      if (b.shipCount !== a.shipCount) return b.shipCount - a.shipCount;
      return a.symbol.localeCompare(b.symbol);
    });

  return (
    <div className="flex flex-col gap-4">
      <span className="font-mono text-xs tracking-widest uppercase text-green-400">
        Known Systems
      </span>

      <div className="flex flex-col gap-3">
        {systems.map(({ symbol, isHQ, shipCount }) => (
          <Link
            key={symbol}
            href={`/systems/${symbol}`}
            className="group rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex items-center justify-between gap-4 hover:border-green-400/30 hover:bg-zinc-900/80 transition-colors"
          >
            {/* Left: symbol + subtitle */}
            <div className="flex flex-col gap-1 min-w-0">
              <span className="font-mono text-base font-semibold text-zinc-100 tracking-wide group-hover:text-green-400 transition-colors truncate">
                {symbol}
              </span>
              <span className="font-mono text-xs text-zinc-500">
                {shipCount === 0
                  ? "No ships present"
                  : shipCount === 1
                  ? "1 ship present"
                  : `${shipCount} ships present`}
              </span>
            </div>

            {/* Right: badges + arrow */}
            <div className="flex items-center gap-2 shrink-0">
              {isHQ && (
                <span className="font-mono text-xs font-semibold tracking-widest uppercase px-2.5 py-0.5 rounded-full bg-green-400/10 text-green-400 border border-green-400/20">
                  HQ
                </span>
              )}
              {shipCount > 0 && (
                <span className="font-mono text-xs font-semibold tracking-widest uppercase px-2.5 py-0.5 rounded-full bg-blue-400/10 text-blue-400 border border-blue-400/20">
                  {shipCount} {shipCount === 1 ? "ship" : "ships"}
                </span>
              )}
              <span className="font-mono text-xs text-zinc-600 group-hover:text-zinc-400 transition-colors">
                →
              </span>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
