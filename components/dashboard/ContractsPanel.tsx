import { Suspense } from "react";
import ContractsData from "./ContractsData";
import ContractsPanelSkeleton from "./ContractsPanelSkeleton";

export default function ContractsPanel() {
  return (
    <Suspense fallback={<ContractsPanelSkeleton />}>
      <ContractsData />
    </Suspense>
  );
}
