type Level = "debug" | "info" | "warn" | "error";

const ranks: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
let minimum: Level = "info";

export function setEngineLogLevel(level: Level): void {
  minimum = level;
}

export function engineLog(level: Level, module: string, message: string, data?: unknown): void {
  if (ranks[level] < ranks[minimum]) return;
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, module, msg: message, data })}\n`);
}

export function createEngineLogger(module: string) {
  return {
    debug: (message: string, data?: unknown) => engineLog("debug", module, message, data),
    info: (message: string, data?: unknown) => engineLog("info", module, message, data),
    warn: (message: string, data?: unknown) => engineLog("warn", module, message, data),
    error: (message: string, data?: unknown) => engineLog("error", module, message, data),
    child: (child: string) => createEngineLogger(`${module}.${child}`),
  };
}
