import { Suspense } from "react";
import Link from "next/link";
import ShipDetail from "@/components/ships/ShipDetail";
import ShipDetailSkeleton from "@/components/ships/ShipDetailSkeleton";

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
    <main className="flex-1 flex flex-col">
      {/* Static back-nav shell — always visible immediately */}
      <div className="border-b border-zinc-800 px-6 py-3">
        <Link
          href="/?tab=fleet"
          className="font-mono text-xs text-zinc-400 hover:text-zinc-200 tracking-wider uppercase transition-colors inline-flex items-center gap-2"
        >
          <span aria-hidden>←</span> Fleet
        </Link>
      </div>

      <div className="flex-1 px-6 py-8 max-w-4xl w-full mx-auto">
        <Suspense fallback={<ShipDetailSkeleton />}>
          <ShipDetailContent paramsPromise={params} />
        </Suspense>
      </div>
    </main>
  );
}
