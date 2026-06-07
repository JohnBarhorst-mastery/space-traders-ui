import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];

export type SellDecision =
  | {
      kind: "TRAVEL";
      targetWaypoint: string;
    }
  | {
      kind: "DOCK";
      targetWaypoint: string;
    }
  | {
      kind: "REFINE";
      produce: Extract<
        components["schemas"]["TradeSymbol"],
        | "IRON"
        | "COPPER"
        | "SILVER"
        | "GOLD"
        | "ALUMINUM"
        | "PLATINUM"
        | "URANITE"
        | "MERITIUM"
      >;
    }
  | {
      kind: "SELL";
      tradeSymbol: components["schemas"]["TradeSymbol"];
      units: number;
    }
  | {
      kind: "COMPLETE";
    };

export function decideSellStep(params: {
  ship: Ship;
  targetMarket: string;
  tradeSymbols?: string[];
  refineProduce: Extract<
    components["schemas"]["TradeSymbol"],
    | "IRON"
    | "COPPER"
    | "SILVER"
    | "GOLD"
    | "ALUMINUM"
    | "PLATINUM"
    | "URANITE"
    | "MERITIUM"
  > | null;
}): SellDecision {
  const { ship, targetMarket, tradeSymbols, refineProduce } = params;

  if (ship.nav.waypointSymbol !== targetMarket) {
    return {
      kind: "TRAVEL",
      targetWaypoint: targetMarket,
    };
  }

  if (ship.nav.status !== "DOCKED") {
    return {
      kind: "DOCK",
      targetWaypoint: targetMarket,
    };
  }

  if (refineProduce) {
    return {
      kind: "REFINE",
      produce: refineProduce,
    };
  }

  const sellable = tradeSymbols
    ? ship.cargo.inventory.filter((item) => tradeSymbols.includes(item.symbol))
    : ship.cargo.inventory.filter((item) => item.symbol !== "FUEL");

  const item = sellable[0];
  if (!item || item.units <= 0) {
    return { kind: "COMPLETE" };
  }

  return {
    kind: "SELL",
    tradeSymbol: item.symbol,
    units: item.units,
  };
}
