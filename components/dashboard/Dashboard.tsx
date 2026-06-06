"use client";

import TabBar from "./TabBar";

type Tab = "agent" | "contracts" | "fleet" | "revenue" | "systems";

export default function Dashboard({
  activeTab,
  children,
}: {
  activeTab: Tab;
  children: React.ReactNode;
}) {
  return (
    <main className="flex-1 flex flex-col max-w-6xl w-full mx-auto px-6 py-6 gap-6">
      <TabBar activeTab={activeTab} />
      <div className="flex-1">{children}</div>
    </main>
  );
}
