import ShipDetailSkeleton from "@/components/ships/ShipDetailSkeleton";

/**
 * Next.js loading.tsx — auto-wraps the page segment in a Suspense boundary.
 * Shown while the route segment is loading (initial navigation to the page).
 */
export default function Loading() {
  return (
    <main className="flex-1 px-6 py-8 max-w-4xl w-full mx-auto">
      <ShipDetailSkeleton />
    </main>
  );
}
