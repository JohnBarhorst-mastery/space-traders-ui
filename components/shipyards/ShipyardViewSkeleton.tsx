export default function ShipyardViewSkeleton() {
  return (
    <div className="flex flex-col gap-6 animate-pulse">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex flex-col gap-2">
          <div className="h-3 w-16 bg-zinc-800 rounded" />
          <div className="h-7 w-52 bg-zinc-800 rounded" />
          <div className="h-3 w-28 bg-zinc-800 rounded" />
        </div>
        <div className="h-5 w-32 bg-zinc-800 rounded" />
      </div>

      {/* Available ships section */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <div className="h-3 w-32 bg-zinc-800 rounded" />
        <div className="h-px w-full bg-zinc-800" />
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex flex-col gap-2 pb-4 border-b border-zinc-800 last:border-0 last:pb-0">
            <div className="flex justify-between items-start">
              <div className="flex flex-col gap-1.5">
                <div className="h-4 w-40 bg-zinc-800 rounded" />
                <div className="h-3 w-64 bg-zinc-800 rounded" />
              </div>
              <div className="h-7 w-28 bg-zinc-800 rounded" />
            </div>
            <div className="flex gap-2">
              {Array.from({ length: 4 }).map((_, j) => (
                <div key={j} className="h-3 w-16 bg-zinc-800 rounded" />
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Routing section skeleton */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3">
        <div className="h-3 w-24 bg-zinc-800 rounded" />
        <div className="h-px w-full bg-zinc-800" />
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className="flex justify-between items-center">
            <div className="h-4 w-36 bg-zinc-800 rounded" />
            <div className="h-7 w-24 bg-zinc-800 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
}
