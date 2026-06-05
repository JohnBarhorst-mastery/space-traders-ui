function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`animate-pulse rounded bg-zinc-800 ${className}`} />
  );
}

function SkeletonCard() {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <Skeleton className="h-5 w-28 rounded-full" />
        <Skeleton className="h-5 w-16 rounded-full flex-shrink-0" />
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3.5 w-48" />
        <Skeleton className="h-3.5 w-36" />
        <Skeleton className="h-3.5 w-40" />
      </div>
      <div className="border-t border-zinc-800 pt-3 flex flex-col gap-2">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-1.5 w-full rounded-full" />
        <Skeleton className="h-3 w-16" />
      </div>
    </div>
  );
}

function SkeletonSection({
  title,
  cards = 1,
}: {
  title: string;
  cards?: number;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          {title}
        </span>
        <Skeleton className="h-4 w-6 rounded-full" />
      </div>
      <div className="flex flex-col gap-3">
        {Array.from({ length: cards }).map((_, i) => (
          <SkeletonCard key={i} />
        ))}
      </div>
    </section>
  );
}

export default function ContractsPanelSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <SkeletonSection title="Available" cards={1} />
      <SkeletonSection title="Accepted" cards={1} />
    </div>
  );
}
