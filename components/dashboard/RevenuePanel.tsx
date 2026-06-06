import { Suspense } from "react";
import RevenueData from "./RevenueData";
import FleetPanelSkeleton from "./FleetPanelSkeleton";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";

export default function RevenuePanel() {
  return (
    <PanelErrorBoundary label="Revenue">
      <Suspense fallback={<FleetPanelSkeleton />}>
        <RevenueData />
      </Suspense>
    </PanelErrorBoundary>
  );
}
