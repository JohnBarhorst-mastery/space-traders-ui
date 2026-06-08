import type { ContractSnapshot } from "@/lib/automation/fleet-orchestrator/types";

export interface ContractSnapshotCache {
  data: ContractSnapshot;
  fetchedAt: number;
  dirty: boolean;
}

let evalTickCounter = 0;

let contractSnapshotCache: ContractSnapshotCache = {
  data: [],
  fetchedAt: 0,
  dirty: true,
};

export function incrementEvalTickCounter(): number {
  evalTickCounter += 1;
  return evalTickCounter;
}

export function getEvalTickCounter(): number {
  return evalTickCounter;
}

export function getContractSnapshotCache(): ContractSnapshotCache {
  return contractSnapshotCache;
}

export function setContractSnapshotCache(cache: ContractSnapshotCache): void {
  contractSnapshotCache = cache;
}

export function markContractSnapshotDirty(): void {
  contractSnapshotCache = {
    ...contractSnapshotCache,
    dirty: true,
  };
}
