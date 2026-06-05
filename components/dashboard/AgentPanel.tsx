import { Suspense } from "react";
import AgentData from "./AgentData";
import AgentPanelSkeleton from "./AgentPanelSkeleton";

export default function AgentPanel() {
  return (
    <Suspense fallback={<AgentPanelSkeleton />}>
      <AgentData />
    </Suspense>
  );
}
