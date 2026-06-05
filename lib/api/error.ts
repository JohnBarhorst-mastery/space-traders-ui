/**
 * SpaceTraders API error response shape.
 * All non-2xx responses from the API follow this structure.
 */
interface SpaceTradersError {
  error: {
    message: string;
    code: number;
    data?: Record<string, unknown>;
  };
}

function isSpaceTradersError(value: unknown): value is SpaceTradersError {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof (value as SpaceTradersError).error?.message === "string" &&
    typeof (value as SpaceTradersError).error?.code === "number"
  );
}

/**
 * Convert an openapi-fetch error value into a human-readable string
 * suitable for display in the UI.
 *
 * openapi-fetch sets `error` to the parsed response body for non-2xx
 * responses, so for SpaceTraders it will be the ErrorResponse object.
 *
 * Special cases:
 *   429 — "Rate limit reached — please try again." (the raw message
 *          mentions IP addresses and burst limits, which isn't useful UX)
 *
 * Falls back to a generic message for unrecognized shapes (network errors,
 * unexpected response formats, etc.).
 */
export function formatApiError(error: unknown): string {
  if (isSpaceTradersError(error)) {
    if (error.error.code === 429) {
      return "Rate limit reached — please try again.";
    }
    return error.error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return "Something went wrong. Please try again.";
}
