export default function MarketViewSkeleton() {
  return (
    <div className="flex flex-col gap-6 animate-pulse">
      {/* Header */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3">
        <div className="h-3 w-16 bg-zinc-800 rounded" />
        <div className="h-7 w-64 bg-zinc-800 rounded" />
        <div className="h-3 w-24 bg-zinc-800 rounded" />
      </div>

      {/* Table */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <div className="h-3 w-24 bg-zinc-800 rounded" />
        <div className="h-px bg-zinc-800 w-full" />
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex gap-4 items-center">
            <div className="h-4 flex-1 bg-zinc-800 rounded" />
            <div className="h-4 w-16 bg-zinc-800 rounded" />
            <div className="h-4 w-20 bg-zinc-800 rounded" />
            <div className="h-4 w-16 bg-zinc-800 rounded" />
            <div className="h-4 w-16 bg-zinc-800 rounded" />
            <div className="h-4 w-16 bg-zinc-800 rounded" />
            <div className="h-4 w-10 bg-zinc-800 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
}
