import "server-only";

import { eq } from "drizzle-orm";
import { db } from "./client";
import { establishedSystems } from "./schema";

// ─── Types ────────────────────────────────────────────────────────────────────

export type EstablishedSystemStatus =
  | "ESTABLISHING"
  | "ESTABLISHED"
  | "UNINHABITABLE";

export interface EstablishedSystemRow {
  systemSymbol: string;
  status: EstablishedSystemStatus;
  probeCount: number;
  traderCount: number;
  shipyardWaypoint: string | null;
  establishedAt: number | null;
  lastSeenAt: number;
}

// ─── Reads ────────────────────────────────────────────────────────────────────

export function getEstablishedSystem(
  systemSymbol: string
): EstablishedSystemRow | null {
  const row = db
    .select()
    .from(establishedSystems)
    .where(eq(establishedSystems.systemSymbol, systemSymbol))
    .get();
  return row ? (row as EstablishedSystemRow) : null;
}

export function getAllEstablishedSystems(): EstablishedSystemRow[] {
  return db.select().from(establishedSystems).all() as EstablishedSystemRow[];
}

export function getEstablishedSystemsByStatus(
  status: EstablishedSystemStatus
): EstablishedSystemRow[] {
  return db
    .select()
    .from(establishedSystems)
    .where(eq(establishedSystems.status, status))
    .all() as EstablishedSystemRow[];
}

// ─── Writes ───────────────────────────────────────────────────────────────────

export function upsertEstablishedSystem(
  row: Omit<EstablishedSystemRow, "lastSeenAt"> & { lastSeenAt?: number }
): void {
  const now = Date.now();
  db.insert(establishedSystems)
    .values({
      systemSymbol: row.systemSymbol,
      status: row.status,
      probeCount: row.probeCount,
      traderCount: row.traderCount,
      shipyardWaypoint: row.shipyardWaypoint ?? null,
      establishedAt: row.establishedAt ?? null,
      lastSeenAt: row.lastSeenAt ?? now,
    })
    .onConflictDoUpdate({
      target: establishedSystems.systemSymbol,
      set: {
        status: row.status,
        probeCount: row.probeCount,
        traderCount: row.traderCount,
        shipyardWaypoint: row.shipyardWaypoint ?? null,
        establishedAt: row.establishedAt ?? null,
        lastSeenAt: row.lastSeenAt ?? now,
      },
    })
    .run();
}

export function markSystemEstablished(
  systemSymbol: string,
  shipyardWaypoint: string,
  probeCount: number,
  traderCount: number
): void {
  const now = Date.now();
  upsertEstablishedSystem({
    systemSymbol,
    status: "ESTABLISHED",
    probeCount,
    traderCount,
    shipyardWaypoint,
    establishedAt: now,
    lastSeenAt: now,
  });
}

export function markSystemEstablishing(
  systemSymbol: string,
  shipyardWaypoint?: string
): void {
  const existing = getEstablishedSystem(systemSymbol);
  upsertEstablishedSystem({
    systemSymbol,
    status: "ESTABLISHING",
    probeCount: existing?.probeCount ?? 0,
    traderCount: existing?.traderCount ?? 0,
    shipyardWaypoint: shipyardWaypoint ?? existing?.shipyardWaypoint ?? null,
    establishedAt: existing?.establishedAt ?? null,
    lastSeenAt: Date.now(),
  });
}

export function markSystemUninhabitable(systemSymbol: string): void {
  upsertEstablishedSystem({
    systemSymbol,
    status: "UNINHABITABLE",
    probeCount: 0,
    traderCount: 0,
    shipyardWaypoint: null,
    establishedAt: null,
    lastSeenAt: Date.now(),
  });
}

export function touchEstablishedSystem(systemSymbol: string): void {
  const row = getEstablishedSystem(systemSymbol);
  if (!row) return;
  db.update(establishedSystems)
    .set({ lastSeenAt: Date.now() })
    .where(eq(establishedSystems.systemSymbol, systemSymbol))
    .run();
}
