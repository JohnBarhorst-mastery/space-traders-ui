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

1. Markets that trade in MINER-produce goods (raw ores, refined metals) — markets
   with no such goods are excluded entirely.
2. Among eligible markets, rank by:
   a. **Most distinct MINER-produce trade types** (breadth — more types = higher score).
      Each tradeable type adds a flat diversity bonus (`1_500` credits/type, uncapped).
   b. **Highest sell-price sum** of top-6 miner goods (weighted, decaying by rank).
   c. **Contract colocation bonus** — `+25_000` if the market is also a contract
      delivery destination, `+5_000` if one is nearby.
3. Distance is used only as a tiebreaker between equal-scoring markets.

Markets without recent snapshot data are not excluded from geographic capacity
counts — only from active ranking. They become rankable once a ship visits them.

## Team Expansion Policy

- Saturate the highest-scoring MARKET with producers up to `PRODUCERS_PER_TEAM_TARGET`
  before starting a new team at any other market.
- New teams are created in descending profitScore order (best unoccupied market first).
- After all markets have one team (market saturation), additional teams are placed
  at the highest-profit markets regardless of existing occupancy.

## Miner Assignment Rules

When assigning unassigned miner ships to teams each tick:

1. **Full teams are hard-excluded** — a team that already has
   `PRODUCERS_PER_TEAM_TARGET` (5) miners cannot receive additional miners.
2. Among teams with remaining capacity, the **highest profitScore team fills
   first** (same ranking as TEAM_BASE selection).
3. Distance to the team's `primaryMiningWaypoint` breaks ties between
   equal-score teams.
4. Ships already assigned to a valid team are never moved.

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
