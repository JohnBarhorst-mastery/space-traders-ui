import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetShipRoleRow = vi.fn();

vi.mock("@/lib/db/fleet", () => ({
  getShipRoleRow: (shipSymbol: string) => mockGetShipRoleRow(shipSymbol),
}));

import { detectPhase } from "@/lib/automation/fleet-orchestrator/phase";

const DEFAULT_THRESHOLDS = { haulerTransitionAt: 3, maturePhaseAt: 12 };

function makeShip(
  symbol: string,
  frameSymbol: "FRAME_SHUTTLE" | "FRAME_LIGHT_FREIGHTER" = "FRAME_SHUTTLE",
  registrationRole: "COMMAND" | "HAULER" = "HAULER"
) {
  return {
    symbol,
    frame: { symbol: frameSymbol },
    registration: { role: registrationRole },
  } as unknown as Parameters<typeof detectPhase>[0][number];
}

describe("phase detection", () => {
  beforeEach(() => {
    mockGetShipRoleRow.mockReset();
  });

  it("returns BOOTSTRAP when there are no automated ships", () => {
    const phase = detectPhase(
      [makeShip("C-1", "FRAME_LIGHT_FREIGHTER", "COMMAND")],
      new Set<string>(),
      null,
      DEFAULT_THRESHOLDS
    );
    expect(phase).toBe("BOOTSTRAP");
  });

  it("returns BOOTSTRAP when 0 shuttle traders exist", () => {
    mockGetShipRoleRow.mockReturnValue({ role: "IDLE" });

    const ships = [
      makeShip("C-1", "FRAME_LIGHT_FREIGHTER", "COMMAND"),
      makeShip("S-1"),
      makeShip("S-2"),
    ];
    const automated = new Set(ships.map((s) => s.symbol));

    const phase = detectPhase(ships, automated, "C-1", DEFAULT_THRESHOLDS);
    expect(phase).toBe("BOOTSTRAP");
  });

  it("returns BOOTSTRAP when only 1 shuttle trader exists (below threshold 3)", () => {
    mockGetShipRoleRow.mockImplementation((sym: string) => {
      if (sym === "S-1") return { role: "TRADER" };
      return { role: "IDLE" };
    });

    const ships = [
      makeShip("C-1", "FRAME_LIGHT_FREIGHTER", "COMMAND"),
      makeShip("S-1"),
      makeShip("S-2"),
    ];
    const automated = new Set(ships.map((s) => s.symbol));

    const phase = detectPhase(ships, automated, "C-1", DEFAULT_THRESHOLDS);
    expect(phase).toBe("BOOTSTRAP");
  });

  it("returns BOOTSTRAP when only 2 shuttle traders exist (below threshold 3)", () => {
    mockGetShipRoleRow.mockImplementation((sym: string) => {
      if (sym === "S-1" || sym === "S-2") return { role: "TRADER" };
      return { role: "IDLE" };
    });

    const ships = [
      makeShip("C-1", "FRAME_LIGHT_FREIGHTER", "COMMAND"),
      makeShip("S-1"),
      makeShip("S-2"),
      makeShip("S-3"),
    ];
    const automated = new Set(ships.map((s) => s.symbol));

    const phase = detectPhase(ships, automated, "C-1", DEFAULT_THRESHOLDS);
    expect(phase).toBe("BOOTSTRAP");
  });

  it("returns GROWTH when exactly haulerTransitionAt (3) shuttle traders exist and fleet < maturePhaseAt", () => {
    mockGetShipRoleRow.mockImplementation((sym: string) => {
      if (sym === "S-1" || sym === "S-2" || sym === "S-3") return { role: "TRADER" };
      return { role: "IDLE" };
    });

    // Fleet of 4 ships — well below maturePhaseAt (12)
    const ships = [
      makeShip("C-1", "FRAME_LIGHT_FREIGHTER", "COMMAND"),
      makeShip("S-1"),
      makeShip("S-2"),
      makeShip("S-3"),
    ];
    const automated = new Set(ships.map((s) => s.symbol));

    const phase = detectPhase(ships, automated, "C-1", DEFAULT_THRESHOLDS);
    expect(phase).toBe("GROWTH");
  });

  it("does not count the command ship as a shuttle trader even if it has FRAME_SHUTTLE", () => {
    // Command ship has FRAME_SHUTTLE and TRADER role — should NOT count
    mockGetShipRoleRow.mockImplementation((sym: string) => {
      if (sym === "C-1" || sym === "S-1" || sym === "S-2") return { role: "TRADER" };
      return { role: "IDLE" };
    });

    const ships = [
      makeShip("C-1", "FRAME_SHUTTLE", "COMMAND"),
      makeShip("S-1"),
      makeShip("S-2"),
    ];
    const automated = new Set(ships.map((s) => s.symbol));

    // Only S-1 and S-2 count as shuttle traders (C-1 excluded) → 2 < 3 → BOOTSTRAP
    const phase = detectPhase(ships, automated, "C-1", DEFAULT_THRESHOLDS);
    expect(phase).toBe("BOOTSTRAP");
  });

  it("does not count a FRAME_LIGHT_FREIGHTER as a shuttle trader even if role is TRADER", () => {
    mockGetShipRoleRow.mockImplementation((sym: string) => {
      if (sym === "H-1" || sym === "S-1" || sym === "S-2") return { role: "TRADER" };
      return { role: "IDLE" };
    });

    const ships = [
      makeShip("C-1", "FRAME_LIGHT_FREIGHTER", "COMMAND"),
      makeShip("H-1", "FRAME_LIGHT_FREIGHTER"), // hauler, not shuttle
      makeShip("S-1"),
      makeShip("S-2"),
    ];
    const automated = new Set(ships.map((s) => s.symbol));

    // Only S-1, S-2 qualify — 2 < 3 → still BOOTSTRAP
    const phase = detectPhase(ships, automated, "C-1", DEFAULT_THRESHOLDS);
    expect(phase).toBe("BOOTSTRAP");
  });

  it("returns MATURE when total fleet >= maturePhaseAt", () => {
    mockGetShipRoleRow.mockImplementation((sym: string) => {
      if (["S-1", "S-2", "S-3"].includes(sym)) return { role: "TRADER" };
      return { role: "IDLE" };
    });

    // 12 ships total — exactly maturePhaseAt
    const ships = Array.from({ length: 12 }, (_, i) =>
      i === 0
        ? makeShip("C-1", "FRAME_LIGHT_FREIGHTER", "COMMAND")
        : makeShip(`S-${i}`)
    );
    const automated = new Set(ships.map((s) => s.symbol));

    const phase = detectPhase(ships, automated, "C-1", DEFAULT_THRESHOLDS);
    expect(phase).toBe("MATURE");
  });
});
