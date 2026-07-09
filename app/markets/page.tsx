import { Suspense } from "react";
import MarketsOverview from "@/components/markets/MarketsOverview";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";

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

async function MarketsPageContent({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<{
    [key: string]: string | string[] | undefined;
  }>;
}) {
  const params = await searchParamsPromise;
  const systemFilter =
    typeof params.system === "string" ? params.system : undefined;

  return <MarketsOverview systemFilter={systemFilter} />;
}

export default function MarketsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  return (
    <main className="flex-1 px-6 py-8 max-w-5xl w-full mx-auto">
      <PanelErrorBoundary label="Markets">
        <Suspense fallback={<MarketsOverviewSkeleton />}>
          <MarketsPageContent searchParamsPromise={searchParams} />
        </Suspense>
      </PanelErrorBoundary>
    </main>
  );
}
