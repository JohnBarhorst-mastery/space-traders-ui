import "server-only";

export type AutomationLogContext = Record<string, unknown>;

type AutomationLogLevel = "info" | "warn" | "error";

const PRIORITY_KEYS = [
  "shipSymbol",
  "taskId",
  "taskType",
  "role",
  "waypointSymbol",
  "targetWaypoint",
  "targetMarket",
  "systemSymbol",
  "contractId",
  "failureKey",
];

function formatValue(value: unknown): string {
  if (value === null) return "null";

  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }

  if (value instanceof Error) {
    return value.message;
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => formatValue(item)).join(",")}]`;
  }

  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "[unserializable]";
    }
  }

  return String(value);
}

function rankContextKey(key: string): number {
  const idx = PRIORITY_KEYS.indexOf(key);
  return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
}

function formatContext(context?: AutomationLogContext): string {
  if (!context) return "";

  const entries = Object.entries(context)
    .filter(([, value]) => value !== undefined)
    .sort(([left], [right]) => {
      const leftRank = rankContextKey(left);
      const rightRank = rankContextKey(right);
      if (leftRank !== rightRank) return leftRank - rightRank;
      return left.localeCompare(right);
    });

  if (entries.length === 0) return "";

  return entries
    .map(([key, value]) => `${key}=${formatValue(value)}`)
    .join(" ");
}

function writeLog(
  level: AutomationLogLevel,
  scope: string,
  message: string,
  context?: AutomationLogContext,
  error?: unknown
): void {
  const formattedContext = formatContext(context);
  const line = formattedContext
    ? `[${scope}] ${message} | ${formattedContext}`
    : `[${scope}] ${message}`;

  const stream = level === "info" ? process.stdout : process.stderr;
  stream.write(`${line}\n`);
  if (error === undefined) return;

  if (error instanceof Error) {
    stream.write(`${error.stack ?? error.message}\n`);
    return;
  }

  stream.write(`${formatValue(error)}\n`);
}

export type AutomationLogger = {
  info: (message: string, context?: AutomationLogContext, error?: unknown) => void;
  warn: (message: string, context?: AutomationLogContext, error?: unknown) => void;
  error: (message: string, context?: AutomationLogContext, error?: unknown) => void;
};

export function createAutomationLogger(scope: string): AutomationLogger {
  return {
    info: (message, context, error) =>
      writeLog("info", scope, message, context, error),
    warn: (message, context, error) =>
      writeLog("warn", scope, message, context, error),
    error: (message, context, error) =>
      writeLog("error", scope, message, context, error),
  };
}
