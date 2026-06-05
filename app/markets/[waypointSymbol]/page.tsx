import { Suspense } from "react";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";
import MarketView from "@/components/markets/MarketView";
import MarketViewSkeleton from "@/components/markets/MarketViewSkeleton";

export default async function MarketPage({
  params,
}: {
  params: Promise<{ waypointSymbol: string }>;
}) {
  const { waypointSymbol } = await params;
  const symbol = waypointSymbol.toUpperCase();

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-4 sm:p-8">
      <div className="max-w-5xl mx-auto">
        <Suspense fallback={<MarketViewSkeleton />}>
          <PanelErrorBoundary>
            <MarketView waypointSymbol={symbol} />
          </PanelErrorBoundary>
        </Suspense>
      </div>
    </main>
  );
}
