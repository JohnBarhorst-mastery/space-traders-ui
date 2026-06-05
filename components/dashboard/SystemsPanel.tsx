import { Suspense } from "react";
import SystemsData from "./SystemsData";
import SystemsPanelSkeleton from "./SystemsPanelSkeleton";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";

export default function SystemsPanel() {
  return (
    <PanelErrorBoundary label="Systems">
      <Suspense fallback={<SystemsPanelSkeleton />}>
        <SystemsData />
      </Suspense>
    </PanelErrorBoundary>
  );
}
