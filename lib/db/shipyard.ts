import "server-only";

import { eq, inArray, desc, sql, gt } from "drizzle-orm";
import { db } from "./client";
import { appMeta, shipyardSnapshots } from "./schema";
import type { components } from "@/lib/api/types";

type Shipyard = components["schemas"]["Shipyard"];

const LAST_KNOWN_SHIP_PRICE_KEY_PREFIX = "ship_price_last_known:";

function buildLastKnownShipPriceKey(shipType: string): string {
  return `${LAST_KNOWN_SHIP_PRICE_KEY_PREFIX}${shipType}`;
}

function saveLastKnownShipPrices(shipyard: Shipyard, snapshotAt: number): void {
  if (!Array.isArray(shipyard.ships) || shipyard.ships.length === 0) return;

  for (const listing of shipyard.ships) {
    const shipType = String(listing.type);
    const purchasePrice = Number(listing.purchasePrice);

    if (!shipType || !Number.isFinite(purchasePrice) || purchasePrice <= 0) {
      continue;
    }

    const value = JSON.stringify({
      shipType,
      purchasePrice,
      waypointSymbol: shipyard.symbol,
      snapshotAt,
    });

    db.insert(appMeta)
      .values({ key: buildLastKnownShipPriceKey(shipType), value })
      .onConflictDoUpdate({
        target: appMeta.key,
        set: { value },
      })
      .run();
  }
}

export type ShipyardSnapshotRow = {
  waypointSymbol: string;
  snapshotAt: number;
  shipyard: Shipyard;
};

export function saveShipyardSnapshot(shipyard: Shipyard): void {
  const snapshotAt = Date.now();

  db.insert(shipyardSnapshots)
    .values({
      waypointSymbol: shipyard.symbol,
      snapshotAt,
      data: JSON.stringify(shipyard),
    })
    .run();

  saveLastKnownShipPrices(shipyard, snapshotAt);
}

export function getLastKnownShipPrice(shipType: string): number | null {
  const row = db
    .select({ value: appMeta.value })
    .from(appMeta)
    .where(eq(appMeta.key, buildLastKnownShipPriceKey(shipType)))
    .get();

  if (!row?.value) return null;

  try {
    const parsed = JSON.parse(row.value) as { purchasePrice?: unknown } | number;
    if (typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }

    const purchasePrice =
      parsed && typeof parsed === "object"
        ? Number((parsed as { purchasePrice?: unknown }).purchasePrice)
        : NaN;

    if (Number.isFinite(purchasePrice) && purchasePrice > 0) {
      return purchasePrice;
    }
  } catch {
    const parsed = Number(row.value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return null;
}

export function getLatestShipyardSnapshot(
  waypointSymbol: string,
  resetDate: Date
): ShipyardSnapshotRow | null {
  const row = db
    .select()
    .from(shipyardSnapshots)
    .where(eq(shipyardSnapshots.waypointSymbol, waypointSymbol))
    .orderBy(desc(shipyardSnapshots.snapshotAt))
    .limit(1)
    .get();

  if (!row) return null;
  if (row.snapshotAt <= resetDate.getTime()) return null;

  return {
    waypointSymbol: row.waypointSymbol,
    snapshotAt: row.snapshotAt,
    shipyard: JSON.parse(row.data) as Shipyard,
  };
}

/**
 * Retrieve the most recent post-reset shipyard snapshot that includes listing
 * prices (`ships`) for a waypoint.
 *
 * Sparse shipyard snapshots (shipTypes only) are skipped.
 */
export function getLatestShipyardPricingSnapshot(
  waypointSymbol: string,
  resetDate: Date
): ShipyardSnapshotRow | null {
  const rows = db
    .select()
    .from(shipyardSnapshots)
    .where(eq(shipyardSnapshots.waypointSymbol, waypointSymbol))
    .orderBy(desc(shipyardSnapshots.snapshotAt))
    .all();

  const resetAt = resetDate.getTime();

  for (const row of rows) {
    if (row.snapshotAt <= resetAt) break;

    const shipyard = JSON.parse(row.data) as Shipyard;
    if ((shipyard.ships?.length ?? 0) === 0) continue;

    return {
      waypointSymbol: row.waypointSymbol,
      snapshotAt: row.snapshotAt,
      shipyard,
    };
  }

  return null;
}

export function getLatestShipyardSnapshotsForWaypoints(
  waypointSymbols: string[],
  resetDate: Date
): Map<string, ShipyardSnapshotRow> {
  if (waypointSymbols.length === 0) return new Map();

  const latestPerWaypoint = db
    .select({
      waypointSymbol: shipyardSnapshots.waypointSymbol,
      snapshotAt: sql<number>`MAX(${shipyardSnapshots.snapshotAt})`,
    })
    .from(shipyardSnapshots)
    .where(
      inArray(shipyardSnapshots.waypointSymbol, waypointSymbols)
    )
    .groupBy(shipyardSnapshots.waypointSymbol)
    .having(gt(sql<number>`MAX(${shipyardSnapshots.snapshotAt})`, resetDate.getTime()))
    .all();

  if (latestPerWaypoint.length === 0) return new Map();

  const lookup = new Map(
    latestPerWaypoint.map((row) => [row.waypointSymbol, row.snapshotAt])
  );

  const candidates = db
    .select()
    .from(shipyardSnapshots)
    .where(inArray(shipyardSnapshots.waypointSymbol, waypointSymbols))
    .all();

  const result = new Map<string, ShipyardSnapshotRow>();

  for (const row of candidates) {
    const latestTs = lookup.get(row.waypointSymbol);
    if (latestTs === undefined) continue;
    if (row.snapshotAt !== latestTs) continue;

    result.set(row.waypointSymbol, {
      waypointSymbol: row.waypointSymbol,
      snapshotAt: row.snapshotAt,
      shipyard: JSON.parse(row.data) as Shipyard,
    });
  }

  return result;
}

/**
 * Return latest post-reset shipyard pricing snapshots (non-empty ships)
 * for a set of waypoints.
 */
export function getLatestShipyardPricingSnapshotsForWaypoints(
  waypointSymbols: string[],
  resetDate: Date
): Map<string, ShipyardSnapshotRow> {
  if (waypointSymbols.length === 0) return new Map();

  const rows = db
    .select()
    .from(shipyardSnapshots)
    .where(inArray(shipyardSnapshots.waypointSymbol, waypointSymbols))
    .orderBy(desc(shipyardSnapshots.snapshotAt))
    .all();

  const result = new Map<string, ShipyardSnapshotRow>();
  const resetAt = resetDate.getTime();

  for (const row of rows) {
    if (row.snapshotAt <= resetAt) break;
    if (result.has(row.waypointSymbol)) continue;

    const shipyard = JSON.parse(row.data) as Shipyard;
    if ((shipyard.ships?.length ?? 0) === 0) continue;

    result.set(row.waypointSymbol, {
      waypointSymbol: row.waypointSymbol,
      snapshotAt: row.snapshotAt,
      shipyard,
    });

    if (result.size === waypointSymbols.length) break;
  }

  return result;
}
