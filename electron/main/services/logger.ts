import { appendFile, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { getPaths } from "./paths";

export type LogLevel = "debug" | "info" | "warn" | "error";

const levels: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 4;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

let minLevel: LogLevel = process.env.NODE_ENV === "production" ? "info" : "debug";
let queue: Promise<void> = Promise.resolve();
let currentBytes = 0;

function logFile(): string {
  return join(getPaths().logs, "main.log");
}

export function setLogLevel(level: LogLevel): void {
  minLevel = level;
}

async function rotateIfNeeded(): Promise<void> {
  try {
    const info = await stat(logFile());
    currentBytes = info.size;
  } catch {
    currentBytes = 0;
  }
  if (currentBytes < MAX_FILE_BYTES) return;
  const file = logFile();
  for (let index = MAX_FILES - 1; index >= 1; index -= 1) {
    const source = index === 1 ? file : `${file}.${index - 1}`;
    const target = `${file}.${index}`;
    try {
      if (index === MAX_FILES - 1) await unlink(target).catch(() => undefined);
      await rename(source, target);
    } catch {
      continue;
    }
  }
  currentBytes = 0;
}

async function pruneOldFiles(): Promise<void> {
  const now = Date.now();
  for (let index = 0; index < MAX_FILES; index += 1) {
    const file = index === 0 ? logFile() : `${logFile()}.${index}`;
    try {
      const info = await stat(file);
      if (now - info.mtimeMs > MAX_AGE_MS) await unlink(file);
    } catch {
      continue;
    }
  }
}

function writeLine(module: string, level: LogLevel, message: string, data?: unknown): void {
  if (levels[level] < levels[minLevel]) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    module,
    msg: message,
    ...(data === undefined ? {} : { data }),
  });
  queue = queue
    .then(async () => {
      await rotateIfNeeded();
      await appendFile(logFile(), `${line}\n`, "utf8");
      currentBytes += Buffer.byteLength(line) + 1;
    })
    .catch(() => {
      process.stderr.write(`${line}\n`);
    });
}

export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  child(module: string): Logger;
}

export function createLogger(module: string): Logger {
  return {
    debug: (message, data) => writeLine(module, "debug", message, data),
    info: (message, data) => writeLine(module, "info", message, data),
    warn: (message, data) => writeLine(module, "warn", message, data),
    error: (message, data) => writeLine(module, "error", message, data),
    child: (childModule) => createLogger(`${module}.${childModule}`),
  };
}

export function flushLogs(): Promise<void> {
  return queue.catch(() => undefined);
}

export function startLogMaintenance(): void {
  void pruneOldFiles();
  setInterval(() => {
    void pruneOldFiles();
  }, 6 * 60 * 60 * 1000).unref();
}
