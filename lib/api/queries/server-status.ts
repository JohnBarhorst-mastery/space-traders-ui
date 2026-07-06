import "server-only";

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { appMeta } from "@/lib/db/schema";
import { purgeStaleCache } from "@/lib/db/reset";

// ─── Types ────────────────────────────────────────────────────────────────────

export type ServerResetInfo = {
  /** Timestamp of the most recent server reset */
  resetDate: Date;
  /** Timestamp of the next scheduled server reset */
  resetNext: Date;
};

/** Shape of the GET /v2 status response (only fields we use) */
type StatusResponse = {
  resetDate: string;
  serverResets: {
    next: string;
    frequency: string;
  };
};

// ─── In-process cache ─────────────────────────────────────────────────────────

const globalForStatus = globalThis as unknown as {
  _serverStatus?: ServerResetInfo & { fetchedAt: number };
};

// ─── app_meta keys ────────────────────────────────────────────────────────────

const KEY_RESET_DATE = "server_reset_date";
const KEY_RESET_NEXT = "server_reset_next";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function readAppMeta(key: string): string | null {
  const row = db
    .select()
    .from(appMeta)
    .where(eq(appMeta.key, key))
    .get();
  return row?.value ?? null;
}

function writeAppMeta(key: string, value: string): void {
  db.insert(appMeta)
    .values({ key, value })
    .onConflictDoUpdate({ target: appMeta.key, set: { value } })
    .run();
}

// ─── Main export ──────────────────────────────────────────────────────────────

/**
 * Get the current server reset dates from the fastest available source.
 *
 * Fallback chain (cheapest → slowest):
 *   1. globalThis._serverStatus  — in-process, zero I/O; valid until resetNext
 *   2. app_meta rows             — SQLite, fast; valid until resetNext
 *   3. GET https://api.spacetraders.io/v2 — network; no auth, not rate-limited
 *
 * On a fresh reset detection (step 3 returns a resetDate that differs from
 * what's stored in app_meta), ALL stale SQLite tables are eagerly purged
 * before the new reset dates are written.
 *
 * All callers pass the returned resetDate to SQLite cache-freshness checks so
 * that any row written before the reset is treated as a cache miss.
 */
export async function getServerResetDate(): Promise<ServerResetInfo> {
  const now = Date.now();

  // 1. In-process cache — fastest path, survives across requests in the same
  //    Node.js process instance. Valid as long as the next reset hasn't passed.
  const cached = globalForStatus._serverStatus;
  if (cached && cached.resetNext.getTime() > now) {
    return { resetDate: cached.resetDate, resetNext: cached.resetNext };
  }

  // 2. SQLite app_meta — survives server restarts / HMR cycles.
  const storedResetDate = readAppMeta(KEY_RESET_DATE);
  const storedResetNext = readAppMeta(KEY_RESET_NEXT);

  if (storedResetDate && storedResetNext) {
    const resetNext = new Date(storedResetNext);
    if (resetNext.getTime() > now) {
      // Still within the current reset cycle — no network call needed.
      const info: ServerResetInfo = {
        resetDate: new Date(storedResetDate),
        resetNext,
      };
      globalForStatus._serverStatus = { ...info, fetchedAt: now };
      return info;
    }
  }

  // 3. Fetch from the SpaceTraders status endpoint.
  //    No auth token required; bypasses the rate-limit queue.
  const response = await fetch("https://api.spacetraders.io/v2", {
    // No Authorization header — this endpoint is public
    headers: { "Content-Type": "application/json" },
    // Never serve a browser-cache hit; we need the real value to detect resets
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(
      `SpaceTraders status endpoint returned ${response.status}: ${response.statusText}`
    );
  }

  const body = (await response.json()) as StatusResponse;
  const freshResetDate = body.resetDate;
  const freshResetNext = body.serverResets.next;

  // Detect a new reset: compare fetched resetDate with what we had stored.
  // A mismatch means a reset occurred since the last time we checked.
  if (storedResetDate && storedResetDate !== freshResetDate) {
    // Purge all stale SQLite data: geographic/market cache tables and all
    // fleet/automation tables (fleet_teams, fleet_team_members, ship_roles,
    // fleet_tasks, mining_jobs, surveys, probe_assignments, plus waypoints,
    // systems, jump_gates, market_snapshots, shipyard_snapshots, app_meta).
    purgeStaleCache();
  }

  // Persist the fresh reset dates to app_meta.
  writeAppMeta(KEY_RESET_DATE, freshResetDate);
  writeAppMeta(KEY_RESET_NEXT, freshResetNext);

  const info: ServerResetInfo = {
    resetDate: new Date(freshResetDate),
    resetNext: new Date(freshResetNext),
  };

  // Update in-process cache.
  globalForStatus._serverStatus = { ...info, fetchedAt: now };

  return info;
}
