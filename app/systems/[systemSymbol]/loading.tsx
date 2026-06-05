export default function Loading() {
  return (
    <div className="flex flex-col gap-6 animate-pulse">
      {/* Map skeleton */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 h-72 w-full" />

      {/* List skeleton */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3">
            <div className="h-4 w-24 rounded bg-zinc-800" />
            <div className="h-4 flex-1 rounded bg-zinc-800" />
            <div className="h-4 w-16 rounded bg-zinc-800" />
          </div>
        ))}
      </div>
    </div>
  );
}
