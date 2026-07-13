import { Suspense } from "react";
import MarketsOverview from "@/components/markets/MarketsOverview";
import MarketComparisons from "@/components/markets/MarketComparisons";
import MarketsTabBar from "@/components/markets/MarketsTabBar";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";
import type { MarketsTab } from "@/components/markets/MarketsTabBar";

// ─── Skeletons ────────────────────────────────────────────────────────────────

function MarketsOverviewSkeleton() {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3 animate-pulse">
      <div className="h-3 w-36 bg-zinc-800 rounded" />
      <div className="h-px w-full bg-zinc-800" />
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="h-16 rounded-lg bg-zinc-800/60" />
      ))}
    </div>
  );
}

function MarketsComparisonsSkeleton() {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3 animate-pulse">
      <div className="h-3 w-52 bg-zinc-800 rounded" />
      <div className="h-px w-full bg-zinc-800" />
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="h-10 rounded bg-zinc-800/60" />
      ))}
    </div>
  );
}

// ─── Page shell (awaits searchParams) ────────────────────────────────────────

async function MarketsPageContent({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<{
    [key: string]: string | string[] | undefined;
  }>;
}) {
  const params = await searchParamsPromise;

  const rawTab = typeof params.tab === "string" ? params.tab : "overview";
  const activeTab: MarketsTab =
    rawTab === "comparisons" ? "comparisons" : "overview";

  const systemFilter =
    typeof params.system === "string" ? params.system : undefined;

  return (
    <div className="flex flex-col gap-4">
      <MarketsTabBar activeTab={activeTab} systemFilter={systemFilter} />

      {activeTab === "comparisons" ? (
        <Suspense fallback={<MarketsComparisonsSkeleton />}>
          <MarketComparisons systemFilter={systemFilter} />
        </Suspense>
      ) : (
        <Suspense fallback={<MarketsOverviewSkeleton />}>
          <MarketsOverview systemFilter={systemFilter} />
        </Suspense>
      )}
    </div>
  );
}

// ─── Route export ─────────────────────────────────────────────────────────────

export default function MarketsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  return (
    <main className="flex-1 px-6 py-8 max-w-5xl w-full mx-auto">
      <PanelErrorBoundary label="Markets">
        <Suspense
          fallback={
            <div className="flex flex-col gap-4">
              {/* Tab bar skeleton */}
              <div className="flex gap-1.5 animate-pulse">
                <div className="h-7 w-20 bg-zinc-800 rounded border border-zinc-700" />
                <div className="h-7 w-24 bg-zinc-800 rounded border border-zinc-700" />
              </div>
              <MarketsOverviewSkeleton />
            </div>
          }
        >
          <MarketsPageContent searchParamsPromise={searchParams} />
        </Suspense>
      </PanelErrorBoundary>
    </main>
  );
}
