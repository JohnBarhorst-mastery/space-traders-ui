import { Suspense } from "react";
import Link from "next/link";
import SystemView from "@/components/systems/SystemView";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";
import Loading from "./loading";

async function SystemContent({
  paramsPromise,
}: {
  paramsPromise: Promise<{ systemSymbol: string }>;
}) {
  const { systemSymbol } = await paramsPromise;
  return <SystemView systemSymbol={systemSymbol.toUpperCase()} />;
}

export default function Page({
  params,
}: PageProps<"/systems/[systemSymbol]">) {
  return (
    <main className="flex-1 flex flex-col">
      {/* Static back-nav — always visible, outside the error boundary */}
      <div className="border-b border-zinc-800 px-6 py-3">
        <Link
          href="/?tab=fleet"
          className="font-mono text-xs text-zinc-400 hover:text-zinc-200 tracking-wider uppercase transition-colors inline-flex items-center gap-2"
        >
          <span aria-hidden>←</span> Fleet
        </Link>
      </div>

      <div className="flex-1 px-6 py-8 max-w-5xl w-full mx-auto">
        <PanelErrorBoundary label="System">
          <Suspense fallback={<Loading />}>
            <SystemContent paramsPromise={params} />
          </Suspense>
        </PanelErrorBoundary>
      </div>
    </main>
  );
}
