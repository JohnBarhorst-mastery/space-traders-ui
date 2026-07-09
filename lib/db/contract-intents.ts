import "server-only";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { contractIntents } from "@/lib/db/schema";

/**
 * Pending contract API operation queued by the Plan phase for execution during
 * the same tick's Execute phase.
 *
 * Written by `planContractOps`, read + deleted by `executeContractOps`. See
 * `.opencode/plans/phase-separated-tick-refactor.md`.
 */
export interface ContractIntent {
  contractId: string;
  action: "ACCEPT" | "FULFILL";
  /** "FULFILL" | "UPFRONT_ONLY" — only meaningful for ACCEPT actions. */
  strategy: "FULFILL" | "UPFRONT_ONLY" | null;
  projectedNetProfit: number | null;
  projectedCost: number | null;
  onAcceptedCredits: number | null;
  expiresAt: number | null;
  createdAt: number;
}

interface UpsertParams {
  contractId: string;
  action: "ACCEPT" | "FULFILL";
  strategy?: "FULFILL" | "UPFRONT_ONLY";
  projectedNetProfit?: number;
  projectedCost?: number;
  onAcceptedCredits?: number;
  expiresAt?: number;
}

/**
 * Insert or replace a contract intent. Composite intent-per-contract is
 * enforced by the PK — a contract can have at most one pending action at a
 * time (and since ACCEPT must precede FULFILL, the two can never coexist).
 */
export function upsertContractIntent(params: UpsertParams): void {
  const now = Date.now();
  db.insert(contractIntents)
    .values({
      contractId: params.contractId,
      action: params.action,
      strategy: params.strategy ?? null,
      projectedNetProfit: params.projectedNetProfit ?? null,
      projectedCost: params.projectedCost ?? null,
      onAcceptedCredits: params.onAcceptedCredits ?? null,
      expiresAt: params.expiresAt ?? null,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: contractIntents.contractId,
      set: {
        action: params.action,
        strategy: params.strategy ?? null,
        projectedNetProfit: params.projectedNetProfit ?? null,
        projectedCost: params.projectedCost ?? null,
        onAcceptedCredits: params.onAcceptedCredits ?? null,
        expiresAt: params.expiresAt ?? null,
        createdAt: now,
      },
    })
    .run();
}

/** Fetch all currently pending contract intents. */
export function listContractIntents(): ContractIntent[] {
  const rows = db.select().from(contractIntents).all();
  return rows.map((row) => ({
    contractId: row.contractId,
    action: row.action as ContractIntent["action"],
    strategy: (row.strategy as ContractIntent["strategy"]) ?? null,
    projectedNetProfit: row.projectedNetProfit ?? null,
    projectedCost: row.projectedCost ?? null,
    onAcceptedCredits: row.onAcceptedCredits ?? null,
    expiresAt: row.expiresAt ?? null,
    createdAt: row.createdAt,
  }));
}

/** Remove a contract intent by contract id (called after successful Execute). */
export function deleteContractIntent(contractId: string): void {
  db.delete(contractIntents)
    .where(eq(contractIntents.contractId, contractId))
    .run();
}

/** Test-only helper: wipe the table between test cases. */
export function __resetContractIntentsForTests(): void {
  db.delete(contractIntents).run();
}
