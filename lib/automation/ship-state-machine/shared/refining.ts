import type { components } from "@/lib/api/types";

import type { Ship } from "../types";

type RefineProduce = Extract<
  components["schemas"]["TradeSymbol"],
  | "IRON"
  | "COPPER"
  | "SILVER"
  | "GOLD"
  | "ALUMINUM"
  | "PLATINUM"
  | "URANITE"
  | "MERITIUM"
  | "FUEL"
>;

const ORE_REFINING_RECIPES: Array<{
  raw: components["schemas"]["TradeSymbol"];
  produce: Extract<
    components["schemas"]["TradeSymbol"],
    "IRON" | "COPPER" | "SILVER" | "GOLD" | "ALUMINUM" | "PLATINUM" | "URANITE" | "MERITIUM"
  >;
}> = [
  { raw: "IRON_ORE", produce: "IRON" },
  { raw: "COPPER_ORE", produce: "COPPER" },
  { raw: "SILVER_ORE", produce: "SILVER" },
  { raw: "GOLD_ORE", produce: "GOLD" },
  { raw: "ALUMINUM_ORE", produce: "ALUMINUM" },
  { raw: "PLATINUM_ORE", produce: "PLATINUM" },
  { raw: "URANITE_ORE", produce: "URANITE" },
  { raw: "MERITIUM_ORE", produce: "MERITIUM" },
];

const FUEL_REFINING_RECIPE: {
  raw: components["schemas"]["TradeSymbol"];
  produce: Extract<components["schemas"]["TradeSymbol"], "FUEL">;
} = {
  raw: "HYDROCARBON",
  produce: "FUEL",
};

export function pickRefineProduceForSymbols(
  ship: Ship,
  allowedRawSymbols?: Set<string>,
  options?: {
    allowOre?: boolean;
    allowFuel?: boolean;
  }
): RefineProduce | null {
  const allowOre = options?.allowOre ?? true;
  const allowFuel = options?.allowFuel ?? true;

  if (allowOre) {
    for (const recipe of ORE_REFINING_RECIPES) {
      if (allowedRawSymbols && !allowedRawSymbols.has(recipe.raw)) {
        continue;
      }
      const units = ship.cargo.inventory.find((i) => i.symbol === recipe.raw)?.units ?? 0;
      if (units >= 100) return recipe.produce;
    }
  }

  if (allowFuel) {
    if (!allowedRawSymbols || allowedRawSymbols.has(FUEL_REFINING_RECIPE.raw)) {
      const units =
        ship.cargo.inventory.find((i) => i.symbol === FUEL_REFINING_RECIPE.raw)?.units ?? 0;
      if (units >= 100) return FUEL_REFINING_RECIPE.produce;
    }
  }

  return null;
}
