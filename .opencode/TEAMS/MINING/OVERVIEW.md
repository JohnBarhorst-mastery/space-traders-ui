# Team Goal

A MINER team is a group of ships dedicated to extracting resources and converting
that extraction into credits quickly and continuously.

Primary objective is profit generation. Contract delivery is opportunistic and
must never block cargo flow.

## System Scope

- MINER teams are same-system only.
- Team assignment, routing, and cargo loops stay inside one system.

## TEAM_BASE Selection

TEAM_BASE is primarily a MARKET location.

Selection priority:

1. MARKET that is also a local contract delivery location.
2. MARKET-only location when no dual-purpose location exists.

FACTION/contract delivery fit is secondary to market viability for now.

## Team Expansion Policy

- Spread teams across the system.
- Seed one MINER team per MARKET location first.
- After market saturation, create additional teams where expected profits are
  highest.

## Team Lifecycle

### Setup phase (initial placement)

- DRIFT is acceptable while ships are being positioned.
- Used to bootstrap teams from current ship positions to assigned mining and
  base waypoints.

### Active phase (steady state)

- HAULER should avoid DRIFT for normal loop operations.
- HAULER loop must be viable on full tank using CRUISE for:
  - `TEAM_BASE -> mining waypoint`
  - `mining waypoint -> TEAM_BASE`
- MINER ships may still DRIFT when needed due to smaller fuel capacity.

## Team Structure

A MINER team is composed of MINER and HAULER ships.

Capacity principle:

- HAULER cargo should be sufficient to clear MINER output efficiently.
- Example: two MINER ships with combined cargo 30 should be paired with at
  least one HAULER with cargo `>= 30`.

## HAULER

Responsibilities:

- Move cargo between MINER ships and TEAM_BASE.
- Apply cargo usability policy for the team.
- Keep cargo turnover fast; do not allow hold clogging.

Requires:

- `MODULE_CARGO_HOLD_II` or better.
- Fuel capacity and routing that support CRUISE loop viability in active phase.

## MINER

Responsibilities:

- Stay near mining location and extract continuously.
- Prefer minimal movement.
- Keep only cargo that is usable for team policy.

Requires:

- `MOUNT_MINING_LASER_I` or better.
- `MODULE_MINERAL_PROCESSOR_I` or better.

## Cargo Usability Policy (Anti-Clog)

For each cargo good, classify in this priority order:

1. `CAN_BE_DELIVERED_FOR_CONTRACT_LOCAL`
   - Deliver only when the team can complete contract delivery locally.
2. `CAN_BE_REFINED_AND_SOLD_AT_BASE`
   - Refine first when processed output is sellable at TEAM_BASE market.
3. `CAN_BE_SOLD_AT_BASE`
   - Sell raw at TEAM_BASE market.
4. `UNUSABLE`
   - Jettison.

Important rule:

- If a contract good cannot be delivered locally for the team, it must be
  treated as normal cargo and routed through refine/sell/jettison policy.
- Contract goods must not be held indefinitely just because they are tied to a
  contract.

## Team Workflow

1. MINER ships extract resources.
2. MINER/HAULER classify goods with cargo usability policy.
3. MINER ships jettison unusable cargo to keep extraction running.
4. HAULER travels from TEAM_BASE to miners, transfers usable cargo.
5. HAULER returns to TEAM_BASE and executes deliver/refine/sell steps.
6. Repeat loop.

## Refining Goal

Refining should be profit-aware at TEAM_BASE.

Example:

- If cargo contains `ALUMINUM_ORE` and TEAM_BASE market buys `ALUMINUM`, refine
  before sell.
- Same concept applies to `IRON_ORE`, `COPPER_ORE`, etc.

We should keep a documented ore -> refined mapping in code/docs and use it in
team cargo policy.
