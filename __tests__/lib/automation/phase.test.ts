import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetShipRoleRow = vi.fn();

vi.mock("@/lib/db/fleet", () => ({
  getShipRoleRow: (shipSymbol: string) => mockGetShipRoleRow(shipSymbol),
}));

import { detectPhase } from "@/lib/automation/fleet-orchestrator/phase";

function makeShip(symbol: string) {
  return {
    symbol,
    nav: {
      systemSymbol: "X1-TEST",
    },
  } as never;
}

describe("phase detection", () => {
  beforeEach(() => {
    mockGetShipRoleRow.mockReset();
  });

  it("returns BOOTSTRAP when there are no automated ships", () => {
    const phase = detectPhase([makeShip("S-1")], new Set<string>(), null);
    expect(phase).toBe("BOOTSTRAP");
  });

  it("uses combined MINER and SIPHONER count for BOOTSTRAP threshold", () => {
    mockGetShipRoleRow.mockImplementation((shipSymbol: string) => {
      if (["S-1", "S-2", "S-3"].includes(shipSymbol)) return { role: "MINER" };
      if (["S-4", "S-5"].includes(shipSymbol)) return { role: "SIPHONER" };
      return { role: "IDLE" };
    });

    const ships = [
      makeShip("C-1"),
      makeShip("S-1"),
      makeShip("S-2"),
      makeShip("S-3"),
      makeShip("S-4"),
      makeShip("S-5"),
    ];
    const automated = new Set(ships.map((ship) => ship.symbol));

    const phase = detectPhase(ships, automated, "C-1");
    expect(phase).toBe("GROWTH");
  });

  it("keeps BOOTSTRAP when combined producers are below threshold", () => {
    mockGetShipRoleRow.mockImplementation((shipSymbol: string) => {
      if (["S-1", "S-2"].includes(shipSymbol)) return { role: "MINER" };
      if (["S-3", "S-4"].includes(shipSymbol)) return { role: "SIPHONER" };
      return { role: "IDLE" };
    });

    const ships = [
      makeShip("C-1"),
      makeShip("S-1"),
      makeShip("S-2"),
      makeShip("S-3"),
      makeShip("S-4"),
    ];
    const automated = new Set(ships.map((ship) => ship.symbol));

    const phase = detectPhase(ships, automated, "C-1");
    expect(phase).toBe("BOOTSTRAP");
  });
});
