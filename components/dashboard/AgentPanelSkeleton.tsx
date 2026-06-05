function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`animate-pulse rounded bg-zinc-800 ${className}`} />
  );
}

function SkeletonStatCard({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-zinc-900 border border-zinc-700/50 p-5">
      <span className="font-mono text-xs tracking-widest uppercase text-green-400">
        {label}
      </span>
      <Skeleton className="h-7 w-28" />
    </div>
  );
}

export default function AgentPanelSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <SkeletonStatCard label="Callsign" />
        <SkeletonStatCard label="Credits" />
        <SkeletonStatCard label="Headquarters" />
        <SkeletonStatCard label="Ships" />
      </div>

      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Faction
          </span>
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      </div>

      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Account
        </span>
        <div className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">
          {["Account ID", "Email", "Created"].map((label) => (
            <div key={label} className="flex flex-col gap-1.5">
              <span className="font-mono text-xs text-green-400/60">{label}</span>
              <Skeleton className="h-4 w-28" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
