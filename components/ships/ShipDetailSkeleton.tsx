function SkeletonBlock({ className }: { className?: string }) {
  return (
    <div className={`rounded bg-zinc-800 animate-pulse ${className ?? ""}`} />
  );
}

function SkeletonCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      {children}
    </div>
  );
}

export default function ShipDetailSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      {/* Header card */}
      <SkeletonCard>
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-2">
            <SkeletonBlock className="h-3 w-10" />
            <SkeletonBlock className="h-7 w-40" />
            <SkeletonBlock className="h-3 w-28" />
          </div>
          <div className="flex flex-col items-end gap-2">
            <SkeletonBlock className="h-5 w-20 rounded-full" />
            <SkeletonBlock className="h-5 w-16 rounded-full" />
          </div>
        </div>
        <div className="border-t border-zinc-800" />
        <div className="grid grid-cols-2 gap-x-6 gap-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-4 w-full" />
          ))}
        </div>
      </SkeletonCard>

      {/* Nav controls */}
      <SkeletonCard>
        <SkeletonBlock className="h-3 w-20" />
        <SkeletonBlock className="h-8 w-full rounded" />
        <div className="flex gap-2">
          <SkeletonBlock className="h-8 w-20 rounded" />
          <SkeletonBlock className="h-8 w-20 rounded" />
        </div>
      </SkeletonCard>

      {/* Resources */}
      <SkeletonCard>
        <SkeletonBlock className="h-3 w-20" />
        <SkeletonBlock className="h-1.5 w-full rounded-full" />
      </SkeletonCard>

      {/* Condition */}
      <SkeletonCard>
        <SkeletonBlock className="h-3 w-20" />
        {Array.from({ length: 3 }).map((_, i) => (
          <SkeletonBlock key={i} className="h-1.5 w-full rounded-full" />
        ))}
      </SkeletonCard>

      {/* Cargo */}
      <SkeletonCard>
        <SkeletonBlock className="h-3 w-16" />
        <SkeletonBlock className="h-1.5 w-full rounded-full" />
        {Array.from({ length: 2 }).map((_, i) => (
          <SkeletonBlock key={i} className="h-4 w-full" />
        ))}
      </SkeletonCard>

      {/* Mounts + Modules */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <SkeletonCard>
          <SkeletonBlock className="h-3 w-16" />
          {Array.from({ length: 2 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-4 w-full" />
          ))}
        </SkeletonCard>
        <SkeletonCard>
          <SkeletonBlock className="h-3 w-16" />
          {Array.from({ length: 2 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-4 w-full" />
          ))}
        </SkeletonCard>
      </div>
    </div>
  );
}
