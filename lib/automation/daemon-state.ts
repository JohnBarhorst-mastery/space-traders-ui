import type { DaemonState } from "./types";

const globalForDaemon = globalThis as unknown as {
  _daemonState: DaemonState | undefined;
  _stopRequested: boolean | undefined;
};

const DEFAULT_STATE: DaemonState = {
  status: "paused",
  lastTickAt: null,
  tickCount: 0,
  recentErrors: [],
};

/** Returns current daemon state. Always returns a valid object (never throws). */
export function getDaemonState(): DaemonState {
  return globalForDaemon._daemonState ?? { ...DEFAULT_STATE };
}

/**
 * Called by instrumentation.ts when the loop starts.
 * Sets status to 'active', resets tickCount and recentErrors.
 */
export function markDaemonStarted(): void {
  globalForDaemon._daemonState = {
    status: "active",
    lastTickAt: null,
    tickCount: 0,
    recentErrors: [],
  };
  globalForDaemon._stopRequested = false;
}

/** Sets status to 'active'. Clears any stop request. */
export function resumeDaemon(): void {
  globalForDaemon._daemonState = {
    ...getDaemonState(),
    status: "active",
  };
  globalForDaemon._stopRequested = false;
}

/** Sets status to 'paused'. Does NOT stop the loop — just pauses tick execution. */
export function pauseDaemon(): void {
  globalForDaemon._daemonState = {
    ...getDaemonState(),
    status: "paused",
  };
}

/** Called by automation-loop.ts after each successful orchestrator tick. */
export function recordTickComplete(): void {
  const current = getDaemonState();
  globalForDaemon._daemonState = {
    ...current,
    status: "active",
    lastTickAt: new Date(),
    tickCount: current.tickCount + 1,
  };
}

/**
 * Called by automation-loop.ts when an error occurs.
 * Sets status to 'error', prepends message to recentErrors (cap at 10).
 */
export function recordDaemonError(message: string): void {
  const current = getDaemonState();
  globalForDaemon._daemonState = {
    ...current,
    status: "error",
    recentErrors: [message, ...current.recentErrors].slice(0, 10),
  };
}

/** Returns true when the loop has been started (not necessarily active). */
export function isDaemonRunning(): boolean {
  return globalForDaemon._daemonState !== undefined;
}

/**
 * Signals the loop to shut down cleanly after the current tick.
 * The loop checks this on each iteration and exits if true.
 * Used for graceful shutdown (e.g. SIGTERM handler).
 */
export function requestStop(): void {
  globalForDaemon._stopRequested = true;
}

/** Returns true if a stop has been requested. */
export function isStopRequested(): boolean {
  return globalForDaemon._stopRequested === true;
}

/** Clears the stop request (called by the loop after it has stopped). */
export function clearStopRequest(): void {
  globalForDaemon._stopRequested = false;
}
