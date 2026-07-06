import { getMyContracts, getAllMyShips } from "@/lib/dal";
import ContractsList from "./ContractsList";

export default async function ContractsData() {
  const [{ data, meta }, ships] = await Promise.all([
    getMyContracts({ page: 1, limit: 20 }),
    getAllMyShips(),
  ]);

  return (
    <ContractsList initialContracts={data} initialMeta={meta} ships={ships} />
  );
}
