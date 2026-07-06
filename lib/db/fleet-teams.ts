import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import { db } from "./client";
import { fleetTeams, fleetTeamMembers } from "./schema";
import type {
  FleetTeam,
  FleetTeamMember,
  FleetTeamMemberRole,
  FleetTeamStatus,
  FleetTeamType,
} from "@/lib/automation/types";

/**
 * Return all team names across every system, optionally filtered by type.
 *
 * Used when generating new team names to guarantee global uniqueness — the
 * UNIQUE constraint on fleet_teams.name is not scoped per-system, so name
 * generation must be aware of all existing names regardless of system.
 */
export function getAllFleetTeamNames(type?: FleetTeamType): string[] {
  const rows = type !== undefined
    ? db.select({ name: fleetTeams.name }).from(fleetTeams).where(eq(fleetTeams.type, type)).all()
    : db.select({ name: fleetTeams.name }).from(fleetTeams).all();
  return rows.map((r) => r.name);
}

export function getFleetTeamsBySystem(
  systemSymbol: string,
  type?: FleetTeamType
): FleetTeam[] {
  const where =
    type === undefined
      ? eq(fleetTeams.systemSymbol, systemSymbol)
      : and(eq(fleetTeams.systemSymbol, systemSymbol), eq(fleetTeams.type, type));

  return db.select().from(fleetTeams).where(where).all() as unknown as FleetTeam[];
}

export function getFleetTeamById(teamId: number): FleetTeam | null {
  const row = db
    .select()
    .from(fleetTeams)
    .where(eq(fleetTeams.id, teamId))
    .limit(1)
    .get();
  return (row as FleetTeam | undefined) ?? null;
}

export function getFleetTeamsByIds(teamIds: number[]): FleetTeam[] {
  if (teamIds.length === 0) return [];
  return db
    .select()
    .from(fleetTeams)
    .where(inArray(fleetTeams.id, teamIds))
    .all() as unknown as FleetTeam[];
}

export function createFleetTeam(params: {
  name: string;
  type: FleetTeamType;
  status: FleetTeamStatus;
  systemSymbol: string;
  baseMarketWaypoint: string;
  baseContractWaypoint?: string | null;
  primaryMiningWaypoint: string;
}): FleetTeam {
  const now = Date.now();
  const [row] = db
    .insert(fleetTeams)
    .values({
      name: params.name,
      type: params.type,
      status: params.status,
      systemSymbol: params.systemSymbol,
      baseMarketWaypoint: params.baseMarketWaypoint,
      baseContractWaypoint: params.baseContractWaypoint ?? null,
      primaryMiningWaypoint: params.primaryMiningWaypoint,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .all();
  return row as unknown as FleetTeam;
}

export function updateFleetTeamStatus(teamId: number, status: FleetTeamStatus): void {
  db.update(fleetTeams)
    .set({ status, updatedAt: Date.now() })
    .where(eq(fleetTeams.id, teamId))
    .run();
}

export function updateFleetTeamRouting(teamId: number, params: {
  baseMarketWaypoint?: string;
  baseContractWaypoint?: string | null;
  primaryMiningWaypoint?: string;
}): void {
  const patch: Partial<typeof fleetTeams.$inferInsert> = {
    updatedAt: Date.now(),
  };
  if (params.baseMarketWaypoint !== undefined) {
    patch.baseMarketWaypoint = params.baseMarketWaypoint;
  }
  if (params.baseContractWaypoint !== undefined) {
    patch.baseContractWaypoint = params.baseContractWaypoint;
  }
  if (params.primaryMiningWaypoint !== undefined) {
    patch.primaryMiningWaypoint = params.primaryMiningWaypoint;
  }

  db.update(fleetTeams).set(patch).where(eq(fleetTeams.id, teamId)).run();
}

export function getFleetTeamMembers(teamId: number): FleetTeamMember[] {
  return db
    .select()
    .from(fleetTeamMembers)
    .where(eq(fleetTeamMembers.teamId, teamId))
    .all() as unknown as FleetTeamMember[];
}

export function getFleetTeamMembersByShips(
  shipSymbols: string[]
): FleetTeamMember[] {
  if (shipSymbols.length === 0) return [];
  return db
    .select()
    .from(fleetTeamMembers)
    .where(inArray(fleetTeamMembers.shipSymbol, shipSymbols))
    .all() as unknown as FleetTeamMember[];
}

export function getFleetTeamMembersByTeamIds(teamIds: number[]): FleetTeamMember[] {
  if (teamIds.length === 0) return [];
  return db
    .select()
    .from(fleetTeamMembers)
    .where(inArray(fleetTeamMembers.teamId, teamIds))
    .all() as unknown as FleetTeamMember[];
}

export function upsertFleetTeamMember(params: {
  teamId: number;
  shipSymbol: string;
  memberRole: FleetTeamMemberRole;
}): FleetTeamMember {
  const now = Date.now();

  db.insert(fleetTeamMembers)
    .values({
      teamId: params.teamId,
      shipSymbol: params.shipSymbol,
      memberRole: params.memberRole,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: fleetTeamMembers.shipSymbol,
      set: {
        teamId: params.teamId,
        memberRole: params.memberRole,
        updatedAt: now,
      },
    })
    .run();

  const row = db
    .select()
    .from(fleetTeamMembers)
    .where(eq(fleetTeamMembers.shipSymbol, params.shipSymbol))
    .limit(1)
    .get();

  return row as unknown as FleetTeamMember;
}

export function removeFleetTeamMember(shipSymbol: string): void {
  db.delete(fleetTeamMembers)
    .where(eq(fleetTeamMembers.shipSymbol, shipSymbol))
    .run();
}
