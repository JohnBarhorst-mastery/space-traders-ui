import "server-only";

import { eq, gt, lte, and } from "drizzle-orm";
import { db } from "./client";
import { surveys as surveysTable } from "./schema";
import type { components } from "@/lib/api/types";

type Survey = components["schemas"]["Survey"];

export type StoredSurvey = typeof surveysTable.$inferSelect;

/**
 * Persist a batch of surveys returned from POST /survey.
 * Upserts by signature — safe to call with overlapping batches.
 */
export function saveSurveys(surveys: Survey[]): void {
  if (surveys.length === 0) return;
  const now = Date.now();
  for (const s of surveys) {
    db.insert(surveysTable)
      .values({
        signature: s.signature,
        waypointSymbol: s.symbol,
        deposits: JSON.stringify(s.deposits),
        expiration: new Date(s.expiration).getTime(),
        size: s.size,
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
  }
}

/**
 * Return all non-expired surveys for a waypoint.
 * Expired rows are not deleted here — call deleteExpiredSurveys periodically.
 */
export function getSurveysForWaypoint(waypointSymbol: string): StoredSurvey[] {
  const now = Date.now();
  return db
    .select()
    .from(surveysTable)
    .where(
      and(
        eq(surveysTable.waypointSymbol, waypointSymbol),
        gt(surveysTable.expiration, now)
      )
    )
    .all();
}

/**
 * Delete a single survey by signature (e.g. when the API reports exhaustion).
 */
export function deleteSurveyBySignature(signature: string): void {
  db.delete(surveysTable)
    .where(eq(surveysTable.signature, signature))
    .run();
}

/**
 * Delete all surveys that have passed their expiration timestamp.
 * Safe to call on every app start or periodically from the loop.
 */
export function deleteExpiredSurveys(): void {
  const now = Date.now();
  db.delete(surveysTable)
    .where(lte(surveysTable.expiration, now))
    .run();
}

/**
 * Reconstruct a full Survey API object from a stored row.
 * Server-side only — used by server actions (e.g. extractResourcesWithSurvey).
 *
 * Client components should use `storedSurveyToApiSurvey` from lib/mining-utils.ts
 * instead (no server-only dependency).
 */
export function storedSurveyToApiSurvey(row: StoredSurvey): Survey {
  return {
    signature: row.signature,
    symbol: row.waypointSymbol,
    deposits: JSON.parse(row.deposits) as Survey["deposits"],
    expiration: new Date(row.expiration).toISOString(),
    size: row.size as Survey["size"],
  };
}
