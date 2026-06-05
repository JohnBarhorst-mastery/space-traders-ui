import { Suspense } from "react";
import ContractsData from "./ContractsData";
import ContractsPanelSkeleton from "./ContractsPanelSkeleton";
import PanelErrorBoundary from "@/components/ui/PanelErrorBoundary";

export default function ContractsPanel() {
  return (
    <PanelErrorBoundary label="Contracts">
      <Suspense fallback={<ContractsPanelSkeleton />}>
        <ContractsData />
      </Suspense>
    </PanelErrorBoundary>
  );
}
