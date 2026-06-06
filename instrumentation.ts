/**
 * Next.js instrumentation hook.
 *
 * This file is loaded once when the server starts (both Node.js and Edge
 * runtimes call register(), but only the Node.js runtime starts the fleet
 * automation loop).
 *
 * Guards:
 *   - NEXT_RUNTIME === 'nodejs'    — only the Node.js process, not Edge
 *   - AUTOMATION_ENABLED === 'true' — opt-in; add to .env.local to activate
 *
 * The loop is fire-and-forget: we deliberately do NOT await it so the server
 * finishes initialising normally.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.AUTOMATION_ENABLED !== "true") return;

  const { runAutomationLoop } = await import(
    "./lib/automation/automation-loop"
  );
  const { markDaemonStarted } = await import("./lib/automation/daemon-state");

  markDaemonStarted();

  // Fire-and-forget — must NOT be awaited or the server will stall on startup.
  runAutomationLoop().catch((err) => {
    console.error("[automation] Loop crashed unexpectedly:", err);
  });
}
