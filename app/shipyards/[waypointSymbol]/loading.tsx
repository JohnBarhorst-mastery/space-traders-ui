import ShipyardViewSkeleton from "@/components/shipyards/ShipyardViewSkeleton";

export default function ShipyardLoading() {
  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-4 sm:p-8">
      <div className="max-w-5xl mx-auto">
        <ShipyardViewSkeleton />
      </div>
    </main>
  );
}
