export function parseTaskFailureCodeHint(taskMessage: string): string | null {
  const match = taskMessage.match(/^([A-Z_]+)\s.*code=(\d+)/);
  if (!match) return null;
  const [, prefix, code] = match;
  return `${prefix}_${code}`;
}

export function buildSellFailureKey(tradeSymbols: string[]): string {
  return `SELL:${normalizeTradeSymbols(tradeSymbols)}`;
}

export function buildPurchaseFailureKey(
  targetShipyard: string,
  shipType: string
): string {
  return `PURCHASE:${targetShipyard}:${shipType}`;
}

export function getSystemFromWaypointSymbol(waypointSymbol: string): string | null {
  const parts = waypointSymbol.split("-");
  if (parts.length < 2) return null;
  return `${parts[0]}-${parts[1]}`;
}

export function normalizeTradeSymbols(tradeSymbols: string[]): string {
  return [...new Set(tradeSymbols)].sort().join(",");
}
