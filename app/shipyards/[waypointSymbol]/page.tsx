import { Suspense } from "react";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";
import ShipyardView from "@/components/shipyards/ShipyardView";
import ShipyardViewSkeleton from "@/components/shipyards/ShipyardViewSkeleton";

export default async function ShipyardPage({
  params,
}: {
  params: Promise<{ waypointSymbol: string }>;
}) {
  const { waypointSymbol } = await params;
  const symbol = waypointSymbol.toUpperCase();

  return (
    <main className="flex-1 px-6 py-8 max-w-5xl w-full mx-auto">
        <Suspense fallback={<ShipyardViewSkeleton />}>
          <PanelErrorBoundary>
            <ShipyardView waypointSymbol={symbol} />
          </PanelErrorBoundary>
        </Suspense>
    </main>
  );
}
