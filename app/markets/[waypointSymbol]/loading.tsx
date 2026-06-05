export default function MarketLoading() {
  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-4 sm:p-8">
      <div className="max-w-5xl mx-auto flex flex-col gap-6 animate-pulse">
        {/* Header skeleton */}
        <div className="flex items-start justify-between">
          <div className="flex flex-col gap-2">
            <div className="h-3 w-20 bg-zinc-800 rounded" />
            <div className="h-7 w-56 bg-zinc-800 rounded" />
            <div className="h-3 w-32 bg-zinc-800 rounded" />
          </div>
          <div className="h-5 w-24 bg-zinc-800 rounded" />
        </div>

        {/* Table skeleton */}
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3">
          <div className="h-3 w-24 bg-zinc-800 rounded" />
          <div className="h-px w-full bg-zinc-800" />
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex gap-4">
              <div className="h-4 w-32 bg-zinc-800 rounded" />
              <div className="h-4 w-16 bg-zinc-800 rounded" />
              <div className="h-4 w-20 bg-zinc-800 rounded" />
              <div className="h-4 w-16 bg-zinc-800 rounded ml-auto" />
              <div className="h-4 w-16 bg-zinc-800 rounded" />
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
