import "server-only";

import createClient from "openapi-fetch";
import type { paths } from "./types";
import { retryingFetch } from "./rate-limit";

const BASE_URL = "https://api.spacetraders.io/v2";

/**
 * Creates a typed openapi-fetch client for the Space Traders API.
 * Pass a Bearer token for authenticated endpoints; omit for public ones.
 *
 * Uses retryingFetch so 429 rate-limit responses are automatically retried
 * after the delay specified in the response body (up to 3 times).
 *
 * Note: Content-Type is intentionally omitted from global headers.
 * openapi-fetch sets it automatically to application/json only on requests
 * that carry a body. Setting it globally causes the API to reject empty-body
 * POSTs (e.g. accept/fulfill contract) with a JSON parse error.
 */
export function createApiClient(token?: string) {
  return createClient<paths>({
    baseUrl: BASE_URL,
    fetch: retryingFetch,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}
