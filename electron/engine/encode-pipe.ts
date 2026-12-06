import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { setPriority, constants as osConstants } from "node:os";
import { AppError } from "../../shared/app-error";

export interface PipeSession {
  writeFrame(frame: Buffer): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
}

export interface PipeSessionOptions {
  ffmpeg: string;
  args: string[];
  frameBytes: number;
  tempPath: string;
  outputPath: string;
  lowPriority?: boolean;
  signal?: AbortSignal;
}

function killChild(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {}
    try {
      child.kill("SIGKILL");
    } catch {}
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

export function createPipeSession(options: PipeSessionOptions): PipeSession {
  const child = spawn(options.ffmpeg, options.args, {
    stdio: ["pipe", "ignore", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });

  if (options.lowPriority && child.pid) {
    try {
      setPriority(child.pid, osConstants.priority.PRIORITY_LOW);
    } catch {}
  }

  let stderr = "";
  let closed = false;
  let exitCode: number | null = null;
  let canceled = Boolean(options.signal?.aborted);
  let spawnError: Error | null = null;

  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
    if (stderr.length > 64_000) stderr = stderr.slice(-32_000);
  });

  const closePromise = new Promise<number | null>((resolve) => {
    child.on("error", (error) => {
      spawnError = error;
      closed = true;
      resolve(null);
    });
    child.on("close", (code) => {
      closed = true;
      exitCode = code;
      resolve(code);
    });
  });

  const onAbort = () => {
    canceled = true;
    killChild(child);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (canceled) killChild(child);

  const tail = () => stderr.trim().split("\n").slice(-4).join(" ");
  const cleanupTemp = async () => {
    if (existsSync(options.tempPath)) {
      await rm(options.tempPath, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const writeFrame = async (frame: Buffer): Promise<void> => {
    if (canceled) throw new AppError("E_CANCELED", "encode canceled", false);
    if (spawnError) throw new AppError("E_IO", spawnError.message, false);
    if (closed) throw new AppError("E_ENCODER", `ffmpeg exited early (${exitCode}): ${tail()}`, false);
    if (frame.byteLength !== options.frameBytes) {
      throw new AppError("E_VALIDATION", `expected ${options.frameBytes} bytes per frame, got ${frame.byteLength}`, false);
    }
    await new Promise<void>((resolve, reject) => {
      const cleanupListeners = () => {
        child.stdin.removeListener("error", onError);
        child.stdin.removeListener("drain", onDrain);
        child.removeListener("close", onClose);
      };
      const onError = (error: Error) => {
        cleanupListeners();
        reject(canceled ? new AppError("E_CANCELED", "encode canceled", false) : new AppError("E_ENCODER", `${error.message}: ${tail()}`, false));
      };
      const onClose = () => {
        cleanupListeners();
        reject(canceled ? new AppError("E_CANCELED", "encode canceled", false) : new AppError("E_ENCODER", `ffmpeg exited early (${exitCode}): ${tail()}`, false));
      };
      const onDrain = () => {
        cleanupListeners();
        resolve();
      };
      child.stdin.once("error", onError);
      child.once("close", onClose);
      const ok = child.stdin.write(frame);
      if (ok) {
        cleanupListeners();
        resolve();
      } else {
        child.stdin.once("drain", onDrain);
      }
    });
  };

  const finish = async (): Promise<void> => {
    try {
      if (canceled) throw new AppError("E_CANCELED", "encode canceled", false);
      if (!closed && !child.stdin.writableEnded) child.stdin.end();
      const code = await closePromise;
      if (canceled) throw new AppError("E_CANCELED", "encode canceled", false);
      if (spawnError) throw new AppError("E_IO", spawnError.message, false);
      if (code !== 0) throw new AppError("E_ENCODER", `ffmpeg exited with ${code}: ${tail()}`, false);
      if (options.tempPath !== options.outputPath) {
        await rename(options.tempPath, options.outputPath);
      }
    } catch (error) {
      await cleanupTemp();
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }
  };

  const abort = async (): Promise<void> => {
    canceled = true;
    killChild(child);
    await closePromise;
    await cleanupTemp();
    options.signal?.removeEventListener("abort", onAbort);
  };

  return { writeFrame, finish, abort };
}
