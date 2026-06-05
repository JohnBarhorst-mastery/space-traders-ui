import { Suspense } from "react";
import FleetData from "./FleetData";
import FleetPanelSkeleton from "./FleetPanelSkeleton";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";

export default function FleetPanel() {
  return (
    <PanelErrorBoundary label="Fleet">
      <Suspense fallback={<FleetPanelSkeleton />}>
        <FleetData />
      </Suspense>
    </PanelErrorBoundary>
  );
}
