import { Suspense } from "react";
import AgentData from "./AgentData";
import AgentPanelSkeleton from "./AgentPanelSkeleton";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";

export default function AgentPanel() {
  return (
    <PanelErrorBoundary label="Agent">
      <Suspense fallback={<AgentPanelSkeleton />}>
        <AgentData />
      </Suspense>
    </PanelErrorBoundary>
  );
}
