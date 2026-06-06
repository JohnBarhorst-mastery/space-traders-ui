# Fleet Orchestration System

## Status: Task 2 COMPLETE

## Tasks

### Task 1 — Types (`lib/automation/types.ts`)
**Status: Pre-existing / DONE**
All types already present: FleetTask, FleetTaskType, FleetTaskStatus, MineTaskMeta,
SellTaskMeta, DeliverContractMeta, RefuelTaskMeta, RepairTaskMeta, TickContext, TickResult,
DaemonStatus, DaemonState, ShipRole, ShipRoleRow.

### Task 2 — Ship State Machine (`lib/automation/ship-state-machine.ts`)
**Status: COMPLETE**

Created `lib/automation/ship-state-machine.ts` (476 lines, zero TS errors).

Key design decisions:
- `import "server-only"` at top; no `"use server"` directive
- Uses `updateTag` from `next/cache` (this Next.js version uses `updateTag`, not `revalidateTag`)
- Uses `createApiClient(ctx.token)` for all API calls (goes through rate-limit queue)
- Stateless per tick — derives all decisions from live `ship` object + task metadata
- At most one API action per `tickShip` call

#### MINE task
- Fuel < 15% → return 'failed' (orchestrator creates REFUEL)
- Navigate (orbit first if DOCKED, then navigate) → dock-then-orbit once arrived
- Cooldown check → return 'continue'
- Cargo full check (contractId or plain) → return 'complete'
- If depositSymbol set: try survey → create survey → plain extract
- If no depositSymbol: plain extract

#### SELL task
- Navigate to targetMarket → dock → sell items one per tick
- Sells `tradeSymbols` list or everything except FUEL
- Tags: my-ships + my-agent

#### DELIVER_CONTRACT task
- Navigate to destinationWaypoint → dock → deliver
- Checks all delivery terms fulfilled via `contract.terms.deliver?.every(...)`
- Tags: my-contracts + my-ships

#### REFUEL task
- Navigate to targetWaypoint → dock → refuel
- Tags: my-ships + my-agent

#### REPAIR task
- Navigate to targetWaypoint → dock → repair
- `repair-ship` has `requestBody?: never` so no body passed
- Tags: my-ships

### Task 3 — Orchestrator (`lib/automation/orchestrator.ts`)
**Status: NOT STARTED**
Will assign tasks to ships, handle MINE → DELIVER_CONTRACT transitions,
create REFUEL/REPAIR tasks when needed.

### Task 4 — Daemon (`lib/automation/daemon.ts`)
**Status: NOT STARTED**
Background loop that calls the orchestrator on each tick.
