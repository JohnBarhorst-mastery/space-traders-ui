# Research: DB Migrations, scrapShip, and SCRAP FleetTaskType

Explored: 2026-07-03
Session: User asked for codebase analysis to plan a SCRAP task implementation.

## Files Examined

- lib/db/client.ts              — migration runner (no drizzle-kit, inline SQL)
- lib/db/schema.ts              — Drizzle table definitions
- lib/actions/shipyard.ts       — scrapShip server action (line 95)
- lib/automation/types.ts       — FleetTaskType, FleetTaskMeta union, TickContext
- lib/automation/ship-state-machine/index.ts   — tickShip switch router
- lib/automation/ship-state-machine/tasks/repair.ts   — closest analog to SCRAP
- lib/automation/ship-state-machine/tasks/purchase.ts — uses server action directly
- lib/automation/tasks/repair-policy.ts        — policy pattern
- lib/automation/tasks/purchase-policy.ts      — policy pattern
- lib/automation/fleet-orchestrator/maintenance.ts   — where REPAIR is triggered
- lib/automation/fleet-orchestrator/task-assigners.ts — createAndAssign* pattern
- lib/automation/fleet-orchestrator/index.ts   — full orchestrator

## Key Findings

### 1. Migration system
- No drizzle-kit, no .sql files, no dedicated migrations folder.
- lib/db/client.ts createDb() function is the sole schema bootstrap.
- Initial tables: one big sqlite.exec() template literal (~lines 41-208) with
  CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS for every table.
- Additive column migrations: try { sqlite.exec('ALTER TABLE x ADD COLUMN y') } catch {}
  blocks (lines 211-274). These are idempotent — run every startup, fail silently
  if column already exists.
- To add a new table: add CREATE TABLE IF NOT EXISTS block to the big sqlite.exec().
- To add a column to existing table: add a try/catch ALTER TABLE block after line 274.
- Also update lib/db/schema.ts with the Drizzle sqliteTable() definition.

### 2. scrapShip
- lib/actions/shipyard.ts lines 95-108
- Signature: scrapShip(shipSymbol: string): Promise<{ error?: string }>
- Calls POST /my/ships/{shipSymbol}/scrap
- Revalidates my-ships and my-agent cache tags on success
- Does NOT record a credit event (unlike purchaseShip)
- "use server" at top of file BUT tickPurchase (purchase.ts line 1) does import
  and call purchaseShip() from the same file — server actions are safe to call
  directly from server-side automation code.
- scrapShip CAN be called from tickScrap, matching the purchase.ts pattern.
- Note: scrapShip does not record credits. The scrap API returns transaction data
  that includes scrap value — tickScrap should call recordCreditEvent like
  tickSell does.

### 3. SCRAP task implementation plan
Files to CREATE:
  lib/automation/tasks/scrap-policy.ts
  lib/automation/ship-state-machine/tasks/scrap.ts

Files to MODIFY:
  lib/automation/types.ts           — add SCRAP to FleetTaskType, ScrapTaskMeta, FleetTaskMeta
  lib/automation/ship-state-machine/index.ts  — add case "SCRAP"
  lib/automation/fleet-orchestrator/task-assigners.ts  — add createAndAssignScrapTask()
  lib/automation/fleet-orchestrator/maintenance.ts     — optional: auto-trigger SCRAP condition
  lib/automation/fleet-orchestrator/index.ts           — wire up createAndAssignScrapTask
