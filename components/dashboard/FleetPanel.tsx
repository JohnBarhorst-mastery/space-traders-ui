import { Suspense } from "react";
import FleetData from "./FleetData";
import FleetPanelSkeleton from "./FleetPanelSkeleton";

export default function FleetPanel() {
  return (
    <Suspense fallback={<FleetPanelSkeleton />}>
      <FleetData />
    </Suspense>
  );
}
