import { formatApiError } from "@/lib/api/error";
import type { TickFailureResult } from "@/lib/automation/types";

export function extractApiErrorMeta(error: unknown): { message: string; code?: number } {
  if (
    typeof error === "object" &&
    error !== null &&
    "error" in error &&
    typeof (error as { error?: { message?: unknown } }).error?.message === "string"
  ) {
    const raw = error as { error: { message: string; code?: unknown } };
    const code = typeof raw.error.code === "number" ? raw.error.code : undefined;
    return { message: raw.error.message, code };
  }

  return { message: formatApiError(error) };
}

export function failedTick(reason: string, code?: number): TickFailureResult {
  return {
    status: "failed",
    reason: code ? `${reason} code=${code}` : reason,
    failureKeyHint: code ? `API_${code}` : undefined,
  };
}
