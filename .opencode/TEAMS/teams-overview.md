# Goal

The goal of TEAMS is to group ships under a shared objective so they can run
predictable, repeatable work loops with team-specific policies.

Team orchestration is handled by the orchestration layer. Team type decides the
team structure, task flow, and operational rules.

Inside this directory, each team type has its own subdirectory and
implementation guidance.

The COMMAND ship remains responsible for fleet growth and team enablement:

- Purchase ships from SHIPYARDs as credits allow.
- Feed newly purchased ships into orchestrator assignment.
- Ensure ships receive ROLE + TASK assignment to join a team.

## Global Team Constraints

- Teams are same-system only.
- Team initialization may use DRIFT while ships are getting into place.
- After setup, each team follows its own steady-state movement rules.

## Team Expansion Policy

- Saturate the highest-scoring MARKET (by miner-produce sell breadth and price)
  before starting a new team at any lower-ranked market.
- New teams are created in descending profitScore order (best unoccupied market first).
- Teams are **hard-capped** at `PRODUCERS_PER_TEAM_TARGET` (5) producer members;
  excess ships are never assigned to an already-full team.
- Only when all existing teams are full should purchases shift toward starting
  additional teams.
- After all markets have one team (market saturation), additional teams are placed
  at the highest-profit markets regardless of existing occupancy.

## Bootstrap Credit Rule

- During BOOTSTRAP, growth spending uses a reduced operating floor (`10_000`)
  rather than the standard long-horizon reserve policy.
- BOOTSTRAP remains active until there are at least 5 dedicated producer ships
  (`MINER` and/or `SIPHONER`, excluding COMMAND).

## Team Name Conventions

Teams use namespacing + incremental suffixes:

- `MINER_TEAM_1`
- `MINER_TEAM_2`
- `SIPHON_TEAM_1`
- ...

## Team Types

- COMMAND: fleet growth, purchase coordination, and team enablement.
- PROBE (SCOUT role): SHIP_PROBE satellites permanently stationed one-per-waypoint as market/shipyard sentinels. Keep pricing data current; probes at shipyards can execute ship purchases on behalf of COMMAND.
- MINING: resource extraction teams around asteroid/field production loops.
- SIPHON: gas extraction teams around gas giant production loops.
