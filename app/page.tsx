import { Suspense } from "react";
import Dashboard from "@/components/dashboard/Dashboard";
import AgentPanel from "@/components/dashboard/AgentPanel";
import ContractsPanel from "@/components/dashboard/ContractsPanel";
import FleetPanel from "@/components/dashboard/FleetPanel";
import RevenuePanel from "@/components/dashboard/RevenuePanel";
import SystemsPanel from "@/components/dashboard/SystemsPanel";
import SettingsPanel from "@/components/dashboard/SettingsPanel";
import {
  resolveDashboardTab,
} from "@/lib/navigation/main-nav";

/**
 * Async Server Component that awaits the searchParams Promise.
 * Must be inside a <Suspense> boundary — with cacheComponents: true,
 * any uncached (dynamic) data access requires a local Suspense.
 */
async function DashboardContent({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { tab } = await searchParamsPromise;
  const activeTab = resolveDashboardTab(tab);

  const panel = {
    agent: <AgentPanel />,
    contracts: <ContractsPanel />,
    fleet: <FleetPanel />,
    revenue: <RevenuePanel />,
    systems: <SystemsPanel />,
    settings: <SettingsPanel />,
  }[activeTab];

  return <Dashboard>{panel}</Dashboard>;
}

function DashboardFallback() {
  return (
    <div className="flex-1 flex items-center justify-center">
      <div className="font-mono text-zinc-600 text-sm tracking-widest animate-pulse uppercase">
        Loading...
      </div>
    </div>
  );
}

export default function Page({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  return (
    <Suspense fallback={<DashboardFallback />}>
      <DashboardContent searchParamsPromise={searchParams} />
    </Suspense>
  );
}
