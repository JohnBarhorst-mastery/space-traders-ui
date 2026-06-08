<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Automation Logging Standard

- For files under `lib/automation/**`, use the shared logger in
  `lib/automation/logger.ts`.
- Do not add new `console.log`, `console.warn`, or `console.error` calls in
  automation modules.
- Prefer structured logging with a short message and context object:
  `logger.info("Assigned SELL task", { shipSymbol, taskId, ... })`.
- Include `shipSymbol` for ship-specific events whenever available.

## Next Cache Boundaries (Automation)

- Do not call Next.js cache APIs (`cacheTag`, `cacheLife`) from
  `lib/automation/**`, `instrumentation.ts`, or other background loop code.
- In automation/background paths, do not call query helpers that rely on
  `"use cache"` + `cacheTag`/`cacheLife`.
- Use live query helpers for background work (for shipyards, use
  `getLiveShipyard`), and reserve cached wrappers for RSC/UI reads.
