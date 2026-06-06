import { Suspense } from "react";
import Dashboard from "@/components/dashboard/Dashboard";
import AgentPanel from "@/components/dashboard/AgentPanel";
import ContractsPanel from "@/components/dashboard/ContractsPanel";
import FleetPanel from "@/components/dashboard/FleetPanel";
import RevenuePanel from "@/components/dashboard/RevenuePanel";
import SystemsPanel from "@/components/dashboard/SystemsPanel";

type Tab = "agent" | "contracts" | "fleet" | "revenue" | "systems";
const VALID_TABS: Tab[] = ["agent", "contracts", "fleet", "revenue", "systems"];

function resolveTab(raw: string | string[] | undefined): Tab {
  if (typeof raw === "string" && (VALID_TABS as string[]).includes(raw)) {
    return raw as Tab;
  }
  return "agent";
}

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
  const activeTab = resolveTab(tab);

  const panel = {
    agent: <AgentPanel />,
    contracts: <ContractsPanel />,
    fleet: <FleetPanel />,
    revenue: <RevenuePanel />,
    systems: <SystemsPanel />,
  }[activeTab];

  return <Dashboard activeTab={activeTab}>{panel}</Dashboard>;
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
