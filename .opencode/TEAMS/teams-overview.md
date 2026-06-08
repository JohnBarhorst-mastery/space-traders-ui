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

- Expand teams over time across the current system.
- Create one team per MARKET location first (system saturation pass).
- After saturation, create additional teams by highest profit potential.
- Fill existing MINER teams to target composition before starting additional
  new teams.
- Target producer count per team is 5 (MINER or SIPHONER by team type), plus at
  least one HAULER.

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
- MINING: resource extraction teams around asteroid/field production loops.
- SIPHON: gas extraction teams around gas giant production loops.
