import { Suspense } from "react";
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
    <main className="flex-1 px-6 py-8 max-w-5xl w-full mx-auto">
        <PanelErrorBoundary label="System">
          <Suspense fallback={<Loading />}>
            <SystemContent paramsPromise={params} />
          </Suspense>
        </PanelErrorBoundary>
    </main>
  );
}
