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
    <main className="flex-1 px-6 py-8 max-w-5xl w-full mx-auto">
        <Suspense fallback={<MarketViewSkeleton />}>
          <PanelErrorBoundary>
            <MarketView waypointSymbol={symbol} />
          </PanelErrorBoundary>
        </Suspense>
    </main>
  );
}
