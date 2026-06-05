export default function SystemsPanelSkeleton() {
  return (
    <div className="flex flex-col gap-4 animate-pulse">
      {/* Section heading */}
      <div className="h-3 w-32 rounded bg-zinc-800" />

      {/* System cards */}
      {Array.from({ length: 3 }).map((_, i) => (
        <div
          key={i}
          className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex items-center justify-between gap-4"
        >
          <div className="flex flex-col gap-2">
            <div className="h-5 w-28 rounded bg-zinc-800" />
            <div className="h-3 w-16 rounded bg-zinc-800" />
          </div>
          <div className="flex items-center gap-2">
            <div className="h-5 w-12 rounded-full bg-zinc-800" />
            <div className="h-5 w-20 rounded-full bg-zinc-800" />
          </div>
        </div>
      ))}
    </div>
  );
}
