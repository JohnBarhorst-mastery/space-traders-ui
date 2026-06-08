# Team Goal

A SIPHON team is a group of ships dedicated to gas extraction and continuous
cargo turnover from gas giant production into credits.

Primary objective is same-system profit generation from siphoned goods.
Contract delivery is opportunistic and must never block cargo flow.

Canonical implementation contract:

- `/.opencode/plans/siphon-team-system-plan.md`

## System Scope

- SIPHON teams are same-system only.
- Team assignment, routing, and cargo loops stay inside one system.

## TEAM_BASE Selection

TEAM_BASE is primarily a MARKET location.

Selection priority:

1. MARKET that is also a local contract delivery location.
2. MARKET-only location when no dual-purpose location exists.
3. MARKET with nearest viable `GAS_GIANT` for primary siphon waypoint.

## Team Expansion Policy

- Spread teams across the system.
- Seed one SIPHON team per MARKET location first.
- After market saturation, create additional teams where expected profits are
  highest.

## Team Lifecycle

### Setup phase (initial placement)

- DRIFT is acceptable while ships are being positioned.
- Used to bootstrap teams from current ship positions to assigned siphon and
  base waypoints.

### Active phase (steady state)

- HAULER should avoid DRIFT for normal loop operations.
- HAULER loop must be viable on full tank using CRUISE for:
  - `TEAM_BASE -> siphon waypoint`
  - `siphon waypoint -> TEAM_BASE`
- SIPHONER ships may still DRIFT when needed due to fuel constraints.

## Team Structure

A SIPHON team is composed of SIPHONER and HAULER ships.

Capacity principle:

- HAULER cargo should be sufficient to clear SIPHONER output efficiently.
- Team should maintain at least one HAULER with sustainable CRUISE loop fuel.

## SIPHONER

Responsibilities:

- Stay at the gas giant and siphon continuously.
- Prefer minimal movement outside handoff and maintenance actions.
- Hold for HAULER when configured handoff threshold is reached.
- Keep only cargo usable for team policy.

Requires:

- `MOUNT_GAS_SIPHON_I` or better.
- `MODULE_GAS_PROCESSOR_I` or better.

## HAULER

Responsibilities:

- Move cargo between SIPHONER ships and TEAM_BASE.
- Transfer from waiting SIPHONER ships and clear waiting state.
- Execute local deliver/refine/sell steps in priority order.
- Keep cargo turnover fast; do not allow hold clogging.

Requires:

- Sufficient cargo capacity for expected siphon throughput.
- Fuel capacity and routing that support CRUISE loop viability in active phase.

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

## Fuel Policy

- Refuel should prefer cargo fuel (`fromCargo`) before buying market fuel.
- This is especially important when SIPHONER refining produces `FUEL`.

## Team Workflow

1. SIPHONER ships siphon resources at the gas giant.
2. SIPHONER/HAULER classify goods with cargo usability policy.
3. SIPHONER ships jettison unusable cargo to keep siphoning running.
4. HAULER travels from TEAM_BASE to siphoners and transfers usable cargo.
5. HAULER returns to TEAM_BASE and executes deliver/refine/sell steps.
6. Repeat loop.

## Refining Goal

Refining should be profit-aware at TEAM_BASE.

Example:

- If cargo contains `HYDROCARBON` and TEAM_BASE market buys `FUEL`, refine
  before sell.
