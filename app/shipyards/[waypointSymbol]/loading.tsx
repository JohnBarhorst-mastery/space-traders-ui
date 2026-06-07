import ShipyardViewSkeleton from "@/components/shipyards/ShipyardViewSkeleton";

export default function ShipyardLoading() {
  return (
    <main className="flex-1 px-6 py-8 max-w-5xl w-full mx-auto">
      <ShipyardViewSkeleton />
    </main>
  );
}
