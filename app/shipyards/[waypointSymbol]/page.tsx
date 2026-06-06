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
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-4 sm:p-8">
      <div className="max-w-5xl mx-auto">
        <Suspense fallback={<ShipyardViewSkeleton />}>
          <PanelErrorBoundary>
            <ShipyardView waypointSymbol={symbol} />
          </PanelErrorBoundary>
        </Suspense>
      </div>
    </main>
  );
}
