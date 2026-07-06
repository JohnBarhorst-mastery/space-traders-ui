import { Suspense } from "react";
import SettingsData from "./SettingsData";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";

function SettingsPanelSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      {[1, 2, 3, 4, 5].map((i) => (
        <div
          key={i}
          className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 animate-pulse h-40"
        />
      ))}
    </div>
  );
}

export default function SettingsPanel() {
  return (
    <PanelErrorBoundary label="Settings">
      <Suspense fallback={<SettingsPanelSkeleton />}>
        <SettingsData />
      </Suspense>
    </PanelErrorBoundary>
  );
}
