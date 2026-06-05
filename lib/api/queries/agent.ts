import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { createApiClient } from "../client";

/**
 * Fetch the authenticated agent's details.
 * Cached for minutes; tagged so mutations can bust immediately via updateTag('my-agent').
 */
export async function getMyAgent(token: string) {
  "use cache";
  cacheTag("my-agent");
  cacheLife("minutes");

  const client = createApiClient(token);
  const { data, error } = await client.GET("/my/agent");

  if (error) {
    throw new Error(`Failed to fetch agent: ${JSON.stringify(error)}`);
  }

  return data.data;
}

/**
 * Fetch recent events for the authenticated agent.
 * Short-lived cache — events accumulate constantly.
 */
export async function getMyAgentEvents(token: string) {
  "use cache";
  cacheLife("seconds");

  const client = createApiClient(token);
  const { data, error } = await client.GET("/my/agent/events");

  if (error) {
    throw new Error(`Failed to fetch agent events: ${JSON.stringify(error)}`);
  }

  return data.data;
}

/**
 * Fetch the authenticated agent's account details.
 * Cached for hours — email/ID rarely change.
 */
export async function getMyAccount(token: string) {
  "use cache";
  cacheTag("my-account");
  cacheLife("hours");

  const client = createApiClient(token);
  const { data, error } = await client.GET("/my/account");

  if (error) {
    throw new Error(`Failed to fetch account: ${JSON.stringify(error)}`);
  }

  return data.data.account;
}
