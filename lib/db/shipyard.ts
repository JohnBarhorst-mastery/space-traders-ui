import "server-only";

import { eq, inArray, desc, sql, gt } from "drizzle-orm";
import { db } from "./client";
import { shipyardSnapshots } from "./schema";
import type { components } from "@/lib/api/types";

type Shipyard = components["schemas"]["Shipyard"];

export type ShipyardSnapshotRow = {
  waypointSymbol: string;
  snapshotAt: number;
  shipyard: Shipyard;
};

export function saveShipyardSnapshot(shipyard: Shipyard): void {
  db.insert(shipyardSnapshots)
    .values({
      waypointSymbol: shipyard.symbol,
      snapshotAt: Date.now(),
      data: JSON.stringify(shipyard),
    })
    .run();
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
