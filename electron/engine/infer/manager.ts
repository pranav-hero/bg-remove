import os from "node:os";
import * as ort from "onnxruntime-node";
import { AppError } from "../../../shared/app-error";
import type {
  InferLoadOptions,
  InferProvider,
  InferSession,
  ResourceMode,
  RunMetric,
  SessionMetadata,
  TensorData,
  TensorDtype,
} from "./types";

ort.env.logLevel = "error";

export interface ProviderBackend {
  create(modelPath: string, provider: InferProvider, mode: ResourceMode): Promise<InferSession>;
}

function defaultProviders(): InferProvider[] {
  if (process.platform === "win32") return ["dml", "webgpu", "cpu"];
  if (process.platform === "darwin") return ["coreml", "cpu"];
  return ["cpu"];
}

function sessionOptionsFor(provider: InferProvider, mode: ResourceMode): ort.InferenceSession.SessionOptions {
  const cores = Math.max(1, os.cpus().length);
  const threads = mode === "eco" ? Math.min(2, cores) : mode === "max" ? Math.max(1, cores - 1) : Math.max(2, Math.floor(cores / 2));
  return {
    executionProviders: [provider],
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    graphOptimizationLevel: "all",
    enableMemPattern: provider === "cpu",
  };
}

function toOrtTensor(tensor: TensorData): ort.Tensor {
  return new ort.Tensor(tensor.dtype, tensor.data as Float32Array, tensor.dims);
}

function fromOrtTensor(tensor: ort.Tensor): TensorData {
  const dtype: TensorDtype = tensor.type === "int32" ? "int32" : tensor.type === "uint8" ? "uint8" : "float32";
  return {
    dtype,
    dims: [...tensor.dims],
    data: tensor.data as Float32Array | Int32Array | Uint8Array,
  };
}

const ortBackend: ProviderBackend = {
  async create(modelPath, provider, mode) {
    const session = await ort.InferenceSession.create(modelPath, sessionOptionsFor(provider, mode));
    const metadata: SessionMetadata = {
      provider,
      inputs: session.inputMetadata.map((item) => ({
        name: item.name,
        dtype: "type" in item ? String(item.type) : "float32",
        dims: "shape" in item && Array.isArray(item.shape) ? item.shape : [],
      })),
      outputs: session.outputMetadata.map((item) => ({
        name: item.name,
        dtype: "type" in item ? String(item.type) : "float32",
        dims: "shape" in item && Array.isArray(item.shape) ? item.shape : [],
      })),
    };
    return {
      provider,
      metadata,
      async run(feeds) {
        const ortFeeds: Record<string, ort.Tensor> = {};
        for (const [key, value] of Object.entries(feeds)) {
          ortFeeds[key] = toOrtTensor(value);
        }
        const results = await session.run(ortFeeds);
        const out: Record<string, TensorData> = {};
        for (const [key, value] of Object.entries(results)) {
          out[key] = fromOrtTensor(value);
        }
        return out;
      },
      async dispose() {
        await session.release();
      },
    };
  },
};

export class InferenceManager {
  private sessions = new Map<string, { session: InferSession; options: InferLoadOptions; lastUsed: number; timer: NodeJS.Timeout | null }>();
  private loading = new Map<string, Promise<InferSession>>();
  private remembered = new Map<string, InferProvider>();
  private metrics: RunMetric[] = [];
  private idleTimeoutMs: number;
  private backend: ProviderBackend;
  private onWarn?: (message: string) => void;

  constructor(options?: { idleTimeoutMs?: number; backend?: ProviderBackend; onWarn?: (message: string) => void }) {
    this.idleTimeoutMs = options?.idleTimeoutMs ?? 300_000;
    this.backend = options?.backend ?? ortBackend;
    this.onWarn = options?.onWarn;
  }

  getRememberedProvider(modelKey: string): InferProvider | undefined {
    return this.remembered.get(modelKey);
  }

  getMetrics(): RunMetric[] {
    return [...this.metrics];
  }

  private pushMetric(metric: RunMetric): void {
    this.metrics.push(metric);
    if (this.metrics.length > 256) this.metrics.shift();
  }

  private resetTimer(modelKey: string): void {
    const entry = this.sessions.get(modelKey);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    if (this.idleTimeoutMs <= 0) return;
    entry.timer = setTimeout(() => {
      void this.unload(modelKey);
    }, this.idleTimeoutMs);
  }

  async load(options: InferLoadOptions): Promise<InferSession> {
    const existing = this.sessions.get(options.modelKey);
    if (existing) {
      existing.lastUsed = Date.now();
      this.resetTimer(options.modelKey);
      return existing.session;
    }
    const inflight = this.loading.get(options.modelKey);
    if (inflight) return inflight;

    const promise = this.loadWithFallback(options).finally(() => {
      this.loading.delete(options.modelKey);
    });
    this.loading.set(options.modelKey, promise);
    return promise;
  }

  private async loadWithFallback(options: InferLoadOptions): Promise<InferSession> {
    const mode = options.resourceMode ?? "balanced";
    const base = options.providers ?? defaultProviders();
    const preferred = this.remembered.get(options.modelKey);
    const ordered = preferred ? [preferred, ...base.filter((ep) => ep !== preferred)] : base;
    let lastError: unknown = null;

    for (const provider of ordered) {
      try {
        const session = await this.backend.create(options.modelPath, provider, mode);
        if (options.warmupFeeds) {
          await session.run(options.warmupFeeds);
        }
        this.remembered.set(options.modelKey, provider);
        this.sessions.set(options.modelKey, { session, options, lastUsed: Date.now(), timer: null });
        this.resetTimer(options.modelKey);
        return session;
      } catch (error) {
        lastError = error;
        this.onWarn?.(`provider ${provider} failed for ${options.modelKey}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new AppError(
      "E_MODEL",
      `all inference providers failed for ${options.modelKey}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      false,
    );
  }

  async run(options: InferLoadOptions, feeds: Record<string, TensorData>): Promise<Record<string, TensorData>> {
    const t0 = performance.now();
    const session = await this.load(options);
    const queueWaitMs = performance.now() - t0;
    const t1 = performance.now();
    try {
      const output = await session.run(feeds);
      const runMs = performance.now() - t1;
      const entry = this.sessions.get(options.modelKey);
      if (entry) {
        entry.lastUsed = Date.now();
        this.resetTimer(options.modelKey);
      }
      this.pushMetric({ modelKey: options.modelKey, provider: session.provider, queueWaitMs, runMs, timestamp: Date.now() });
      return output;
    } catch (error) {
      const failedProvider = session.provider;
      this.onWarn?.(`runtime failure on ${failedProvider} for ${options.modelKey}; falling back`);
      await this.unload(options.modelKey);
      const all = options.providers ?? defaultProviders();
      const idx = all.indexOf(failedProvider);
      const remaining = idx >= 0 ? all.slice(idx + 1) : all.filter((ep) => ep !== failedProvider);
      if (remaining.length === 0) throw error;
      this.remembered.delete(options.modelKey);
      const retrySession = await this.load({ ...options, providers: remaining });
      const t2 = performance.now();
      const output = await retrySession.run(feeds);
      this.pushMetric({
        modelKey: options.modelKey,
        provider: retrySession.provider,
        queueWaitMs: performance.now() - t0,
        runMs: performance.now() - t2,
        timestamp: Date.now(),
      });
      return output;
    }
  }

  async unload(modelKey: string): Promise<void> {
    const entry = this.sessions.get(modelKey);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.sessions.delete(modelKey);
    await entry.session.dispose();
  }

  async unloadAll(): Promise<void> {
    const keys = [...this.sessions.keys()];
    await Promise.all(keys.map((key) => this.unload(key)));
  }
}
