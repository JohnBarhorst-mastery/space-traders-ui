import "server-only";

const globalForAutomationSignals = globalThis as unknown as {
  _automationSignalHooksRegistered: boolean | undefined;
  _automationShutdownRequested: boolean | undefined;
};

export function registerAutomationShutdownHooks(requestStop: () => void): void {
  if (globalForAutomationSignals._automationSignalHooksRegistered) return;
  globalForAutomationSignals._automationSignalHooksRegistered = true;

  const handleSignal = (signal: "SIGINT" | "SIGTERM") => {
    const exitCode = signal === "SIGINT" ? 130 : 143;

    // A second signal means "exit now".
    if (globalForAutomationSignals._automationShutdownRequested) {
      process.exit(exitCode);
    }

    globalForAutomationSignals._automationShutdownRequested = true;
    requestStop();

    const forceExitTimer = setTimeout(() => {
      process.exit(exitCode);
    }, 10_000);

    if (typeof forceExitTimer.unref === "function") {
      forceExitTimer.unref();
    }
  };

  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));
}
