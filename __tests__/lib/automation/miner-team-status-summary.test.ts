import { describe, expect, it } from "vitest";

import { evaluateTeamFillStatuses } from "@/lib/automation/tasks/miner-team-policy";

describe("automation status team summaries", () => {
  it("counts full team producer fill from all team members", () => {
    const teams = [
      {
        id: 1,
        baseMarketWaypoint: "X1-TEST-M1",
        primaryMiningWaypoint: "X1-TEST-A1",
      },
    ];

    const members = [
      { teamId: 1, shipSymbol: "S-1", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "S-2", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "S-3", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "S-4", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "S-5", memberRole: "MINER" },
    ];

    const fill = evaluateTeamFillStatuses({
      teams,
      members,
      producersPerTeamTarget: 5,
    });

    expect(fill).toEqual([
      {
        teamId: 1,
        producerCount: 5,
        haulerCount: 0,
        missingProducers: 0,
        missingHauler: true,
        isFull: false,
      },
    ]);
  });

  it("tracks automated producer and hauler counts separately", () => {
    const members = [
      { teamId: 1, shipSymbol: "S-1", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "S-2", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "S-3", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "S-4", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "S-5", memberRole: "MINER" },
      { teamId: 1, shipSymbol: "H-1", memberRole: "HAULER" },
    ];

    const automatedShipSet = new Set(["S-1", "S-2", "S-3"]);

    const automatedProducerCount = members.filter(
      (member) =>
        (member.memberRole === "MINER" || member.memberRole === "SIPHONER") &&
        automatedShipSet.has(member.shipSymbol)
    ).length;
    const automatedHaulerCount = members.filter(
      (member) =>
        member.memberRole === "HAULER" && automatedShipSet.has(member.shipSymbol)
    ).length;

    expect(automatedProducerCount).toBe(3);
    expect(automatedHaulerCount).toBe(0);
  });
});
