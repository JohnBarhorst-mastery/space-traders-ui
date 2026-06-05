"use server";

import { deleteSurveyBySignature } from "@/lib/db/surveys";

/**
 * Remove a single survey by signature.
 *
 * Called by the auto-extract loop when the SpaceTraders API returns a survey
 * exhaustion / expiration error (error message contains "exhaust" or "expir").
 * Removes the stale row so the next loop tick picks a different survey.
 */
export async function removeSurvey(signature: string): Promise<void> {
  deleteSurveyBySignature(signature);
}
