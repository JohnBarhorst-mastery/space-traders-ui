# Team Goal

The COMMAND team is a single ship (the elected command ship) responsible for
fleet growth and team enablement.

Primary objective:

- Expand total fleet capability as quickly and safely as possible.

Secondary objective:

- Perform shipyard intel routes when purchase decisions are blocked by missing
  listing visibility.

Note: COMMAND no longer hauls as a fallback for SIPHON teams. It may still
perform a single-run HAUL for MINER teams when no dedicated hauler is available
and no purchase work is pending.

## Core Responsibilities

- Purchase new ships according to fleet purchase priority.
- Accelerate team formation by ensuring new hulls can be assigned into MINER
  team structure quickly.
- Perform shipyard intel fallback work when purchase decisions are blocked by
  missing listing visibility AND no probe is stationed at the target shipyard.
- Yield immediately to higher-priority growth opportunities as they appear.

## Probe Delegation

Once SHIP_PROBE satellites are stationed at shipyard waypoints, COMMAND no longer
needs to travel for ship purchases. `findShipyardStationedProbe` in purchase.ts
detects any probe already at the target shipyard and delegates the PURCHASE task
to it, keeping COMMAND free for TRADE tasks indefinitely.

## Geographic Capacity vs. Market Quality

Purchase expansion uses **structural capacity** (any marketplace with a nearby
mining waypoint) rather than market-data quality to determine how many MINER
teams the system can support. This ensures COMMAND continues buying ships even
before all potential base markets have been visited.

Actual team base selection (which market a new team is assigned to) uses the
full quality-ranked candidates list, which requires fresh snapshot data.

## Phase-Aware Credit Policy

### BOOTSTRAP

- Spend aggressively to grow the fleet.
- Keep only a small operating floor for fuel/recovery.
- Purchase condition:
  - `credits - purchasePrice >= 10_000`

### GROWTH / MATURE

- Revert to normal reserve policy.
- Purchase condition follows configured reserve threshold.

## Team Fill Policy

Before starting additional new MINER teams, fill existing teams first.

A MINER team is considered **full** when:

- it has exactly `PRODUCERS_PER_TEAM_TARGET` (5) producer members assigned,
- it has at least 1 HAULER member,
- and it can run as an ACTIVE team under CRUISE loop viability rules.

Full teams cannot receive new miner assignments. Ships are always assigned to
the highest-profit team with remaining capacity first.

Expansion rule:

- If any existing team is not full, purchases should support filling those teams.
- Only when all existing teams are full should purchases shift toward starting
  additional teams.

## Command Task Priority

1. Execute/prepare next ship purchase.
2. Resolve purchase blockers (shipyard intel/repositioning support).
3. Run finite HAUL fallback work (MINER teams only).

At every tick, COMMAND should be able to preempt fallback work if (1) or (2)
becomes available.
