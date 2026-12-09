import { MessageChannelMain, utilityProcess } from "electron";
import type { UtilityProcess, WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { AppError } from "../../../shared/app-error";
import type { EngineEvent, EngineResponse } from "../../../shared/engine-protocol";
import { ENGINE_PROTOCOL_VERSION } from "../../../shared/engine-protocol";
import { getSettings } from "./settings";
import { engineInitConfig } from "./engine-init";
import { createLogger } from "./logger";
import { broadcastEvent } from "./events";
import { applyProcessPriority } from "./process-priority";

const log = createLogger("engine-supervisor");
const ENGINE_PATH = join(__dirname, "../engine/index.js");
const REQUEST_TIMEOUT_MS = 30_000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

type Status = "stopped" | "starting" | "running" | "failed";

class EngineSupervisor {
  private child: UtilityProcess | null = null;
  private status: Status = "stopped";
  private pending = new Map<string, Pending>();
  private restarts = 0;
  private heartbeat: NodeJS.Timeout | null = null;
  private missedHeartbeats = 0;
  private stopping = false;
  private spawning: Promise<void> | null = null;
  private lastActivity = Date.now();
  private portActivity = Date.now();
  private activePorts = 0;
  private idleTimer: NodeJS.Timeout | null = null;

  getStatus(): Status {
    return this.status;
  }

  private setStatus(status: Status): void {
    this.status = status;
    broadcastEvent("engine:status", { status });
  }

  async ensureStarted(): Promise<void> {
    if (this.child && this.status === "running") return;
    if (this.spawning) return this.spawning;
    this.spawning = this.spawn().finally(() => {
      this.spawning = null;
    });
    return this.spawning;
  }

  private async spawn(): Promise<void> {
    if (this.stopping) throw new AppError("E_ENGINE", "engine is shutting down");
    this.setStatus("starting");
    const child = utilityProcess.fork(ENGINE_PATH, [], {
      serviceName: "bg-engine",
      stdio: "pipe",
      env: { ...process.env },
    });
    this.child = child;

    child.stdout?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line.trim()) log.info("engine stdout", { line });
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line.trim()) log.warn("engine stderr", { line });
      }
    });

    child.on("message", (message: unknown) => {
      this.handleMessage(message);
    });

    child.on("exit", (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.stopHeartbeat();
      this.stopIdleWatch();
      this.failPending(new AppError("E_ENGINE", `engine exited with code ${code}`, true));
      if (this.stopping) {
        this.setStatus("stopped");
        return;
      }
      this.setStatus("failed");
      log.error("engine exited", { code, restarts: this.restarts });
      if (this.restarts < 5) {
        this.restarts += 1;
        const delay = Math.min(500 * 2 ** this.restarts, 10_000);
        setTimeout(() => {
          void this.spawn().catch((error: unknown) => log.error("engine restart failed", { reason: String(error) }));
        }, delay);
      }
    });

    await this.call("init", engineInitConfig(), 5000).catch((error: unknown) => {
      log.error("engine init failed", { reason: String(error) });
      throw error;
    });

    if (child.pid) {
      try {
        applyProcessPriority(child.pid, engineInitConfig().priority);
      } catch (error) {
        log.warn("priority not applied", { reason: String(error) });
      }
    }

    this.restarts = 0;
    this.lastActivity = Date.now();
    this.setStatus("running");
    this.startHeartbeat();
    this.startIdleWatch();
  }

  private startIdleWatch(): void {
    this.stopIdleWatch();
    this.idleTimer = setInterval(() => {
      const minutes = getSettings().engineIdleUnloadMin;
      if (minutes <= 0 || this.status !== "running" || this.pending.size > 0 || this.activePorts > 0) return;
      const recent = Math.max(this.lastActivity, this.portActivity);
      if (Date.now() - recent < minutes * 60_000) return;
      log.info("engine idle unload");
      void this.shutdown();
    }, 30_000);
  }

  private stopIdleWatch(): void {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.missedHeartbeats = 0;
    this.heartbeat = setInterval(() => {
      if (this.pending.size > 0) return;
      void this.call("ping", {}, 20_000).then(
        (res) => {
          this.missedHeartbeats = 0;
          const stats = res as { lastPortActivityAt?: number; activePorts?: number } | undefined;
          if (typeof stats?.lastPortActivityAt === "number") {
            this.portActivity = Math.max(this.portActivity, stats.lastPortActivityAt);
          }
          if (typeof stats?.activePorts === "number") {
            this.activePorts = stats.activePorts;
          }
        },
        (error: unknown) => {
          if (error instanceof AppError && error.code === "E_ENGINE") return;
          this.missedHeartbeats += 1;
          if (this.missedHeartbeats >= 10) {
            log.error("engine heartbeat lost");
            this.child?.kill();
          }
        },
      );
    }, 5000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private failPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  call(
    method: string,
    params: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS,
    onProgress?: (values: Record<string, unknown>) => void,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject(new AppError("E_ENGINE", "engine is not running", true));
    if (signal?.aborted) return Promise.reject(new AppError("E_CANCELED", "canceled", false));
    if (method !== "ping") this.lastActivity = Date.now();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.progressListeners.delete(id);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        child.postMessage({ v: ENGINE_PROTOCOL_VERSION, kind: "cancel", id });
        const pending = this.pending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(id);
        cleanup();
        reject(new AppError("E_CANCELED", `${method} canceled`, false));
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        reject(new AppError("E_TIMEOUT", `engine timeout on ${method}`, true));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      if (onProgress) this.progressListeners.set(id, onProgress);
      signal?.addEventListener("abort", onAbort, { once: true });
      child.postMessage({ v: ENGINE_PROTOCOL_VERSION, kind: "request", id, method, params });
    });
  }

  private progressListeners = new Map<string, (values: Record<string, unknown>) => void>();

  cancel(id: string): void {
    this.child?.postMessage({ v: ENGINE_PROTOCOL_VERSION, kind: "cancel", id });
  }

  kill(): boolean {
    return this.child?.kill() ?? false;
  }

  attachPort(contents: WebContents): void {
    const child = this.child;
    if (!child) throw new AppError("E_ENGINE", "engine is not running", true);
    this.lastActivity = Date.now();
    this.activePorts += 1;
    const { port1, port2 } = new MessageChannelMain();
    child.postMessage({ kind: "port" }, [port1]);
    contents.postMessage("bg:engine-port", null, [port2]);
  }

  configure(mode: "eco" | "balanced" | "max"): void {
    this.applyPriority(mode === "eco" ? "low" : mode === "max" ? "normal" : "below-normal");
    if (this.status !== "running") return;
    void this.call("engine:configure", { resourceMode: mode }, 5000).catch((error: unknown) => {
      log.warn("engine configure failed", { reason: String(error) });
    });
  }

  applyPriority(priority: "low" | "below-normal" | "normal"): void {
    const pid = this.child?.pid;
    if (pid) applyProcessPriority(pid, priority);
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    this.stopHeartbeat();
    this.stopIdleWatch();
    const child = this.child;
    if (!child) {
      this.stopping = false;
      return;
    }
    try {
      await this.call("shutdown", {}, 1000);
    } catch {
      child.kill();
    }
    let exited = false;
    child.once("exit", () => {
      exited = true;
    });
    await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 2000))]);
    if (!exited) child.kill();
    this.restarts = 0;
    this.stopping = false;
    this.setStatus("stopped");
  }

  private handleMessage(raw: unknown): void {
    const message = raw as EngineResponse | EngineEvent;
    if (message.kind === "response") {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.ok) pending.resolve(message.result);
      else {
        pending.reject(
          new AppError(message.error?.code as never, message.error?.message ?? "engine error", message.error?.retryable ?? false),
        );
      }
      return;
    }
    if (message.kind === "event") {
      if (message.method === "progress") {
        this.lastActivity = Date.now();
        broadcastEvent("engine:event", { method: message.method, params: message.params });
        const params = message.params as { requestId?: string; id?: string } | undefined;
        const key = params?.requestId ?? params?.id;
        if (key) {
          this.progressListeners.get(key)?.(params as Record<string, unknown>);
        }
      }
    }
  }

  async bench(iterations: number, bytes: number): Promise<{ roundTripMs: { p50: number; p95: number; max: number }; throughputMBps: number; bytes: number }> {
    await this.ensureStarted();
    const samples: number[] = [];
    for (let index = 0; index < iterations; index += 1) {
      const start = performance.now();
      await this.call("ping", {});
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const pick = (q: number) => samples[Math.min(samples.length - 1, Math.floor(samples.length * q))] ?? 0;

    const buffer = Buffer.alloc(bytes, 7);
    const started = performance.now();
    const rounds = 8;
    for (let index = 0; index < rounds; index += 1) {
      await this.call("echo", buffer);
    }
    const seconds = (performance.now() - started) / 1000;
    const throughputMBps = seconds > 0 ? (bytes * rounds) / (1024 * 1024) / seconds : 0;

    return {
      roundTripMs: { p50: pick(0.5), p95: pick(0.95), max: samples[samples.length - 1] ?? 0 },
      throughputMBps,
      bytes,
    };
  }
}

export const engineSupervisor = new EngineSupervisor();
