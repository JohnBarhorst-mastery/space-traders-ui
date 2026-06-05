import { getMyContracts, getMyShips } from "@/lib/dal";
import ContractsList from "./ContractsList";

export default async function ContractsData() {
  const [{ data, meta }, { data: ships }] = await Promise.all([
    getMyContracts({ page: 1, limit: 20 }),
    getMyShips({ page: 1, limit: 20 }),
  ]);

  return (
    <ContractsList initialContracts={data} initialMeta={meta} ships={ships} />
  );
}
