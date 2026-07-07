import type { components } from "@/lib/api/types";

export type Ship = components["schemas"]["Ship"];
export type Waypoint = components["schemas"]["Waypoint"];
export type ContractSnapshot = components["schemas"]["Contract"][];

export type OutstandingContractTerm = {
  contractId: string;
  tradeSymbol: string;
  destinationWaypoint: string;
  unitsRemaining: number;
};

export type IdleReasonCode =
  | "BEACON_UNASSIGNED"
  | "HAULER_WAITING_PICKUP"
  | "NO_CARGO_CAPACITY"
  | "NO_MINABLE_WAYPOINT"
  | "NO_WAYPOINT_CACHE"
  | "TASK_BACKOFF"
  | "WAITING_FOR_TRADE_ROUTES"
  | "NO_ASSIGNMENT";

export type MinerCargoDisposition = {
  selfSellSymbols: string[];
  keepForHaulerSymbols: string[];
  jettisonSymbols: string[];
};

export type MinerTeamRoutingContext = {
  teamId: number;
  teamName: string;
  teamType: "MINER" | "SIPHON";
  teamStatus: "SETUP" | "ACTIVE";
  baseMarketWaypoint: string;
  baseContractWaypoint: string | null;
  primaryMiningWaypoint: string;
};

export type GamePhase = "BOOTSTRAP" | "GROWTH" | "MATURE";
