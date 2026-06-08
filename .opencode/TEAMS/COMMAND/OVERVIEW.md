# Team Goal

The COMMAND team is a single ship (the elected command ship) responsible for
fleet growth and team enablement.

Primary objective:

- Expand total fleet capability as quickly and safely as possible.

Secondary objective:

- Keep contributing useful throughput (typically finite HAUL fallback) when
  growth work is temporarily blocked.

## Core Responsibilities

- Purchase new ships according to fleet purchase priority.
- Accelerate team formation by ensuring new hulls can be assigned into MINER
  team structure quickly.
- Perform shipyard intel fallback work when purchase decisions are blocked by
  missing listing visibility.
- Yield immediately to higher-priority growth opportunities as they appear.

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

- it has at least 5 producer members (`MINER` for MINER teams, `SIPHONER` for
  SIPHON teams),
- it has at least 1 HAULER member,
- and it can run as an ACTIVE team under CRUISE loop viability rules.

Expansion rule:

- If any existing team is not full, purchases should support filling those teams.
- Only when all existing teams are full should purchases shift toward starting
  additional teams.

## Command Task Priority

1. Execute/prepare next ship purchase.
2. Resolve purchase blockers (shipyard intel/repositioning support).
3. Run finite HAUL fallback work.

At every tick, COMMAND should be able to preempt fallback work if (1) or (2)
becomes available.
