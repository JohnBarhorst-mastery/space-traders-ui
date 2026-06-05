function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`animate-pulse rounded bg-zinc-800 ${className}`} />
  );
}

function ShipCardSkeleton() {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      {/* Ship name + role badge */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Callsign
          </span>
          <Skeleton className="h-5 w-36" />
        </div>
        <Skeleton className="h-5 w-16 rounded-full flex-shrink-0" />
      </div>

      {/* Divider */}
      <div className="border-t border-zinc-800" />

      {/* Stats row */}
      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-green-400/60">Status</span>
          <Skeleton className="h-4 w-20" />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-green-400/60">Location</span>
          <Skeleton className="h-4 w-28" />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-green-400/60">Fuel</span>
          <div className="flex items-center gap-2">
            <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
              <div className="h-full w-3/4 rounded-full bg-zinc-700 animate-pulse" />
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-green-400/60">Cargo</span>
          <div className="flex items-center gap-2">
            <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
              <div className="h-full w-1/3 rounded-full bg-zinc-700 animate-pulse" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const SHIP_COUNT = 4;

export default function FleetPanelSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      {/* Header row */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Fleet
          </span>
          <Skeleton className="h-5 w-6 rounded-full" />
        </div>
        <Skeleton className="h-8 w-28 rounded" />
      </div>

      {/* Fleet overview stats */}
      <div className="grid grid-cols-3 gap-4">
        {["Total Ships", "In Transit", "Docked"].map((label) => (
          <div
            key={label}
            className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-2"
          >
            <span className="font-mono text-xs tracking-widest uppercase text-green-400">
              {label}
            </span>
            <Skeleton className="h-6 w-10" />
          </div>
        ))}
      </div>

      {/* Ship cards grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: SHIP_COUNT }).map((_, i) => (
          <ShipCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}
