import "server-only";

import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { contractState, contractTermState } from "@/lib/db/schema";

// ─── Types ────────────────────────────────────────────────────────────────────

export type ContractStatus =
  | "OFFERED"
  | "ACCEPTED"
  | "FULFILLED"
  | "EXPIRED"
  | "ABANDONED"
  | "REJECTED";

export type ContractStrategy = "FULFILL" | "UPFRONT_ONLY";

export interface ContractStateRow {
  contractId: string;
  factionSymbol: string;
  type: string;
  status: ContractStatus;
  acceptedAt: number | null;
  fulfilledAt: number | null;
  expiresAt: number;
  deadlineToAcceptAt: number | null;
  onAcceptedCredits: number;
  onFulfilledCredits: number;
  strategy: ContractStrategy | null;
  projectedNetProfit: number | null;
  projectedCost: number | null;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ContractTermRow {
  contractId: string;
  tradeSymbol: string;
  destinationSymbol: string;
  unitsRequired: number;
  unitsFulfilled: number;
  lastSyncedAt: number;
}

// ─── Read helpers ─────────────────────────────────────────────────────────────

export function getContractStateRow(contractId: string): ContractStateRow | null {
  const row = db
    .select()
    .from(contractState)
    .where(eq(contractState.contractId, contractId))
    .get();
  return row ? (row as ContractStateRow) : null;
}

export function listContractsByStatus(
  statuses: ContractStatus[]
): ContractStateRow[] {
  if (statuses.length === 0) return [];
  return db
    .select()
    .from(contractState)
    .where(inArray(contractState.status, statuses))
    .all() as ContractStateRow[];
}

/** Returns OFFERED and ACCEPTED contracts — the "live" set. */
export function listActiveContracts(): ContractStateRow[] {
  return listContractsByStatus(["OFFERED", "ACCEPTED"]);
}

export function getContractTermRows(contractId: string): ContractTermRow[] {
  return db
    .select()
    .from(contractTermState)
    .where(eq(contractTermState.contractId, contractId))
    .all() as ContractTermRow[];
}

/** Terms for all contracts in the ACCEPTED status. */
export function getAcceptedContractTermRows(): Array<{
  contract: ContractStateRow;
  term: ContractTermRow;
}> {
  const accepted = listContractsByStatus(["ACCEPTED"]);
  if (accepted.length === 0) return [];
  const contractIds = accepted.map((c) => c.contractId);
  const terms = db
    .select()
    .from(contractTermState)
    .where(inArray(contractTermState.contractId, contractIds))
    .all() as ContractTermRow[];
  const byId = new Map(accepted.map((c) => [c.contractId, c]));
  return terms
    .map((t) => {
      const contract = byId.get(t.contractId);
      return contract ? { contract, term: t } : null;
    })
    .filter((x): x is { contract: ContractStateRow; term: ContractTermRow } => x !== null);
}

// ─── Write helpers ────────────────────────────────────────────────────────────

export interface UpsertContractInput {
  contractId: string;
  factionSymbol: string;
  type: string;
  status: ContractStatus;
  acceptedAt?: number | null;
  fulfilledAt?: number | null;
  expiresAt: number;
  deadlineToAcceptAt?: number | null;
  onAcceptedCredits: number;
  onFulfilledCredits: number;
  strategy?: ContractStrategy | null;
  projectedNetProfit?: number | null;
  projectedCost?: number | null;
  notes?: string | null;
}

/**
 * Insert-or-update a contract state row. Preserves `createdAt` when updating.
 * Callers pass the full desired state; this helper does not merge silently.
 */
export function upsertContractState(input: UpsertContractInput): void {
  const now = Date.now();
  const existing = getContractStateRow(input.contractId);
  const createdAt = existing?.createdAt ?? now;

  db.insert(contractState)
    .values({
      contractId: input.contractId,
      factionSymbol: input.factionSymbol,
      type: input.type,
      status: input.status,
      acceptedAt: input.acceptedAt ?? null,
      fulfilledAt: input.fulfilledAt ?? null,
      expiresAt: input.expiresAt,
      deadlineToAcceptAt: input.deadlineToAcceptAt ?? null,
      onAcceptedCredits: input.onAcceptedCredits,
      onFulfilledCredits: input.onFulfilledCredits,
      strategy: input.strategy ?? null,
      projectedNetProfit: input.projectedNetProfit ?? null,
      projectedCost: input.projectedCost ?? null,
      notes: input.notes ?? null,
      createdAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: contractState.contractId,
      set: {
        factionSymbol: input.factionSymbol,
        type: input.type,
        status: input.status,
        acceptedAt: input.acceptedAt ?? null,
        fulfilledAt: input.fulfilledAt ?? null,
        expiresAt: input.expiresAt,
        deadlineToAcceptAt: input.deadlineToAcceptAt ?? null,
        onAcceptedCredits: input.onAcceptedCredits,
        onFulfilledCredits: input.onFulfilledCredits,
        strategy: input.strategy ?? null,
        projectedNetProfit: input.projectedNetProfit ?? null,
        projectedCost: input.projectedCost ?? null,
        notes: input.notes ?? null,
        updatedAt: now,
      },
    })
    .run();
}

/**
 * Set only the status + relevant lifecycle fields. Used for local transitions
 * (EXPIRED, REJECTED, ABANDONED) where we don't have a fresh contract snapshot
 * from the server.
 */
export function updateContractStatus(params: {
  contractId: string;
  status: ContractStatus;
  fulfilledAt?: number | null;
  acceptedAt?: number | null;
  strategy?: ContractStrategy | null;
  notes?: string | null;
  projectedNetProfit?: number | null;
  projectedCost?: number | null;
}): void {
  const now = Date.now();
  const set: Record<string, unknown> = {
    status: params.status,
    updatedAt: now,
  };
  if (params.fulfilledAt !== undefined) set.fulfilledAt = params.fulfilledAt;
  if (params.acceptedAt !== undefined) set.acceptedAt = params.acceptedAt;
  if (params.strategy !== undefined) set.strategy = params.strategy;
  if (params.notes !== undefined) set.notes = params.notes;
  if (params.projectedNetProfit !== undefined)
    set.projectedNetProfit = params.projectedNetProfit;
  if (params.projectedCost !== undefined)
    set.projectedCost = params.projectedCost;

  db.update(contractState)
    .set(set)
    .where(eq(contractState.contractId, params.contractId))
    .run();
}

export interface UpsertContractTermInput {
  contractId: string;
  tradeSymbol: string;
  destinationSymbol: string;
  unitsRequired: number;
  unitsFulfilled: number;
}

export function upsertContractTerm(input: UpsertContractTermInput): void {
  const now = Date.now();
  db.insert(contractTermState)
    .values({
      contractId: input.contractId,
      tradeSymbol: input.tradeSymbol,
      destinationSymbol: input.destinationSymbol,
      unitsRequired: input.unitsRequired,
      unitsFulfilled: input.unitsFulfilled,
      lastSyncedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        contractTermState.contractId,
        contractTermState.tradeSymbol,
        contractTermState.destinationSymbol,
      ],
      set: {
        unitsRequired: input.unitsRequired,
        unitsFulfilled: input.unitsFulfilled,
        lastSyncedAt: now,
      },
    })
    .run();
}

/**
 * Delete all term rows for a contract. Used before reinserting a fresh set
 * so that terms which disappear from the server (unlikely, but possible on
 * schema drift) don't leak into our state.
 */
export function deleteContractTerms(contractId: string): void {
  db.delete(contractTermState)
    .where(eq(contractTermState.contractId, contractId))
    .run();
}

export function deleteContractState(contractId: string): void {
  db.delete(contractTermState)
    .where(eq(contractTermState.contractId, contractId))
    .run();
  db.delete(contractState)
    .where(eq(contractState.contractId, contractId))
    .run();
}

/**
 * Bulk-mark ACCEPTED contracts with expired deadlines as EXPIRED. Returns the
 * number of rows affected. Called each tick after reconcile.
 */
export function markContractsExpiredIfPastDeadline(now: number): number {
  const result = db
    .update(contractState)
    .set({ status: "EXPIRED", updatedAt: now })
    .where(
      and(
        or(
          eq(contractState.status, "ACCEPTED"),
          eq(contractState.status, "OFFERED")
        ),
        sql`${contractState.expiresAt} < ${now}`
      )
    )
    .run();
  return result.changes ?? 0;
}
