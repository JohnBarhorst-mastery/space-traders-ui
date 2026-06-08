import { getCooldownRemaining } from "@/lib/ship-capabilities";

import type { Ship } from "../types";

export function calcNextTickAt(ship: Ship): number {
  const cooldownMs = getCooldownRemaining(ship) * 1000;
  if (ship.nav.status === "IN_TRANSIT") {
    const arrival = new Date(ship.nav.route.arrival).getTime();
    return Math.max(Date.now() + cooldownMs, arrival + 500);
  }
  return cooldownMs > 0 ? Date.now() + cooldownMs : 0;
}
