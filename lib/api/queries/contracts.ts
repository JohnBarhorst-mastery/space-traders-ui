import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { createApiClient } from "../client";

export interface ContractsPage {
  data: import("../types").components["schemas"]["Contract"][];
  meta: import("../types").components["schemas"]["Meta"];
}

/**
 * Fetch a page of the authenticated agent's contracts.
 * Cached per (token, page, limit) tuple.
 * Tagged so mutations can immediately expire via updateTag('my-contracts').
 */
export async function getMyContracts(
  token: string,
  opts: { page?: number; limit?: number } = {}
): Promise<ContractsPage> {
  "use cache";
  cacheTag("my-contracts");
  cacheLife("minutes");

  const { page = 1, limit = 20 } = opts;
  const client = createApiClient(token);

  const { data, error } = await client.GET("/my/contracts", {
    params: { query: { page, limit } },
  });

  if (error) {
    throw new Error(`Failed to fetch contracts: ${JSON.stringify(error)}`);
  }

  return { data: data.data, meta: data.meta };
}
