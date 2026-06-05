// Shared overlay types used by SystemView, WaypointItem, SystemMapClient, and SystemMap.

export interface ShipInfo {
  shortName: string;
  status: "DOCKED" | "IN_ORBIT" | "IN_TRANSIT";
}

export interface ContractInfo {
  tradeSymbol: string;
  remaining: number;
}

export type ShipsByWaypoint = Record<string, ShipInfo[]>;
export type ContractsByWaypoint = Record<string, ContractInfo[]>;
