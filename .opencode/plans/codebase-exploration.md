# Codebase Exploration — Full Summary

Date: 2026-07-02  
Purpose: Comprehensive reference for all major subsystems.  
See progress.md for per-feature history.

## Key file index

- Automation config:           lib/automation/fleet-config.ts
- Type contracts:              lib/automation/types.ts
- Main loop:                   lib/automation/automation-loop.ts
- Loop start/stop:             lib/automation/daemon-state.ts
- Fleet orchestrator:          lib/automation/fleet-orchestrator/index.ts
- Phase detection:             lib/automation/fleet-orchestrator/phase.ts
- Team sync:                   lib/automation/fleet-orchestrator/team-sync.ts
- Team policy/ranking:         lib/automation/tasks/miner-team-policy.ts
- Ship purchasing:             lib/automation/fleet-orchestrator/purchase.ts
- Ship state machine:          lib/automation/ship-state-machine/index.ts
- DB schema:                   lib/db/schema.ts
- Fleet DB helpers:            lib/db/fleet.ts
- Fleet team DB helpers:       lib/db/fleet-teams.ts
- Ship capabilities:           lib/ship-capabilities.ts
- Server Actions (automation): lib/actions/automation.ts
- API route (status):          app/api/automation/status/route.ts
- API route (live fleet):      app/api/fleet/live/route.ts
- Automation UI panel:         components/dashboard/FleetAutomationPanel.tsx
- Instrumentation (startup):   instrumentation.ts
- Nav structure:               lib/navigation/main-nav.ts
