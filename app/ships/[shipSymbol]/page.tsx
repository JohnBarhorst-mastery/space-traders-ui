import { Suspense } from "react";
import ShipDetail from "@/components/ships/ShipDetail";
import ShipDetailSkeleton from "@/components/ships/ShipDetailSkeleton";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";

async function ShipDetailContent({
  paramsPromise,
}: {
  paramsPromise: Promise<{ shipSymbol: string }>;
}) {
  const { shipSymbol } = await paramsPromise;

  return <ShipDetail shipSymbol={shipSymbol} />;
}

export default function Page({
  params,
}: PageProps<"/ships/[shipSymbol]">) {
  return (
    <main className="flex-1 px-6 py-8 max-w-4xl w-full mx-auto">
        <PanelErrorBoundary label="Ship">
          <Suspense fallback={<ShipDetailSkeleton />}>
            <ShipDetailContent paramsPromise={params} />
          </Suspense>
        </PanelErrorBoundary>
    </main>
  );
}
