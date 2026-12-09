import { join } from "node:path";
import { AppError } from "../../../shared/app-error";
import type { InferenceManager } from "../infer/manager";
import type { ResourceMode, TensorData } from "../infer/types";

const MEAN = [0.485, 0.456, 0.406] as const;
const STD = [0.229, 0.224, 0.225] as const;

export interface FrameEmbeddings {
  clipId: string;
  frame: number;
  modelId: string;
  feats0: TensorData;
  feats1: TensorData;
  feats2: TensorData;
  feats2NoMem: TensorData;
  visionPosEmbed: TensorData;
  byteSize: number;
}

export function embeddingBudgetBytes(mode: ResourceMode): number {
  if (mode === "eco") return 128 * 1024 * 1024;
  if (mode === "max") return 512 * 1024 * 1024;
  return 256 * 1024 * 1024;
}

export function preprocessRgbToNchw(rgb: Uint8Array, size: number, out?: Float32Array): Float32Array {
  const plane = size * size;
  const target = out && out.length === plane * 3 ? out : new Float32Array(plane * 3);
  const inv255 = 1 / 255;
  const rScale = inv255 / STD[0];
  const gScale = inv255 / STD[1];
  const bScale = inv255 / STD[2];
  const rBias = MEAN[0] / STD[0];
  const gBias = MEAN[1] / STD[1];
  const bBias = MEAN[2] / STD[2];

  for (let i = 0, p = 0; i < plane; i += 1, p += 3) {
    target[i] = (rgb[p] ?? 0) * rScale - rBias;
    target[plane + i] = (rgb[p + 1] ?? 0) * gScale - gBias;
    target[plane * 2 + i] = (rgb[p + 2] ?? 0) * bScale - bBias;
  }
  return target;
}

function tensorBytes(tensor: TensorData): number {
  return tensor.data.byteLength;
}

export class EmbeddingCache {
  private entries = new Map<string, FrameEmbeddings>();
  private totalBytes = 0;

  constructor(private budgetBytes: number) {}

  static key(clipId: string, frame: number, modelId: string): string {
    return `${clipId}:${frame}:${modelId}`;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  setBudget(budgetBytes: number): void {
    this.budgetBytes = Math.max(0, budgetBytes);
    this.trim();
  }

  get(clipId: string, frame: number, modelId: string): FrameEmbeddings | null {
    const key = EmbeddingCache.key(clipId, frame, modelId);
    const hit = this.entries.get(key);
    if (!hit) return null;
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  set(entry: FrameEmbeddings): void {
    if (entry.byteSize > this.budgetBytes) return;
    const key = EmbeddingCache.key(entry.clipId, entry.frame, entry.modelId);
    const prev = this.entries.get(key);
    if (prev) {
      this.totalBytes -= prev.byteSize;
      this.entries.delete(key);
    }
    this.entries.set(key, entry);
    this.totalBytes += entry.byteSize;
    this.trim();
  }

  evictClip(clipId: string): void {
    const prefix = `${clipId}:`;
    for (const [key, entry] of this.entries) {
      if (key.startsWith(prefix)) {
        this.totalBytes -= entry.byteSize;
        this.entries.delete(key);
      }
    }
  }

  evictModel(modelId: string): void {
    const suffix = `:${modelId}`;
    for (const [key, entry] of this.entries) {
      if (key.endsWith(suffix)) {
        this.totalBytes -= entry.byteSize;
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  private trim(): void {
    while (this.totalBytes > this.budgetBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.entries.get(oldestKey);
      if (oldest) this.totalBytes -= oldest.byteSize;
      this.entries.delete(oldestKey);
    }
  }
}

interface QueuedEncode {
  clipId: string;
  frame: number;
  modelId: string;
  priority: "interactive" | "user" | "tracking";
  epoch: number;
  loadRgb: () => Promise<Uint8Array>;
  resolve: (value: { embeddings: FrameEmbeddings; encodeMs: number; cached: boolean }) => void;
  reject: (error: Error) => void;
}

export class EmbeddingService {
  readonly cache: EmbeddingCache;
  private interactiveEpoch = 0;
  private queue: QueuedEncode[] = [];
  private active = false;
  private inputPool: Float32Array | null = null;
  private inflight = new Map<string, Promise<{ embeddings: FrameEmbeddings; encodeMs: number; cached: boolean }>>();
  private inflightTasks = new Map<string, QueuedEncode>();

  constructor(
    private manager: InferenceManager,
    private modelsRoot: string,
    private resourceMode: ResourceMode = "balanced",
  ) {
    this.cache = new EmbeddingCache(embeddingBudgetBytes(resourceMode));
  }

  setResourceMode(mode: ResourceMode): void {
    this.resourceMode = mode;
    this.cache.setBudget(embeddingBudgetBytes(mode));
  }

  releaseClip(clipId: string): void {
    this.cache.evictClip(clipId);
  }

  prepareFrame(
    clipId: string,
    frame: number,
    loadRgb: () => Promise<Uint8Array>,
    options?: { modelId?: string; priority?: "interactive" | "user" | "tracking" },
  ): Promise<{ embeddings: FrameEmbeddings; encodeMs: number; cached: boolean }> {
    const modelId = options?.modelId ?? "sam2.1-tiny-video";
    const priority = options?.priority ?? "interactive";
    const cached = this.cache.get(clipId, frame, modelId);
    if (cached) {
      return Promise.resolve({ embeddings: cached, encodeMs: 0, cached: true });
    }
    const key = EmbeddingCache.key(clipId, frame, modelId);
    const running = this.inflight.get(key);
    const existingTask = this.inflightTasks.get(key);
    if (running && existingTask) {
      if (priority === "interactive") {
        this.interactiveEpoch += 1;
        existingTask.epoch = this.interactiveEpoch;
        const kept: QueuedEncode[] = [];
        for (const item of this.queue) {
          if (item.priority === "interactive" && EmbeddingCache.key(item.clipId, item.frame, item.modelId) !== key) {
            item.reject(new AppError("E_CANCELED", "superseded by newer frame", false));
          } else {
            kept.push(item);
          }
        }
        this.queue = kept;
      } else {
        existingTask.priority = priority;
      }
      return running;
    }

    let epoch = this.interactiveEpoch;
    if (priority === "interactive") {
      this.interactiveEpoch += 1;
      epoch = this.interactiveEpoch;
      const kept: QueuedEncode[] = [];
      for (const item of this.queue) {
        if (item.priority === "interactive") {
          item.reject(new AppError("E_CANCELED", "superseded by newer frame", false));
        } else {
          kept.push(item);
        }
      }
      this.queue = kept;
    }

    const promise = new Promise<{ embeddings: FrameEmbeddings; encodeMs: number; cached: boolean }>((resolve, reject) => {
      const task: QueuedEncode = { clipId, frame, modelId, priority, epoch, loadRgb, resolve, reject };
      this.inflightTasks.set(key, task);
      if (priority === "user") {
        this.queue.unshift(task);
      } else if (priority === "interactive") {
        const idx = this.queue.findIndex((item) => item.priority !== "user");
        if (idx === -1) this.queue.push(task);
        else this.queue.splice(idx, 0, task);
      } else {
        this.queue.push(task);
      }
      void this.drain();
    });
    this.inflight.set(key, promise);
    void promise.finally(() => {
      if (this.inflight.get(key) === promise) {
        this.inflight.delete(key);
        this.inflightTasks.delete(key);
      }
    }).catch(() => undefined);
    return promise;
  }

  private async drain(): Promise<void> {
    if (this.active) return;
    this.active = true;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift();
        if (!next) break;
        if (next.priority === "interactive" && next.epoch !== this.interactiveEpoch) {
          next.reject(new AppError("E_CANCELED", "superseded by newer frame", false));
          continue;
        }
        try {
          const hit = this.cache.get(next.clipId, next.frame, next.modelId);
          if (hit) {
            next.resolve({ embeddings: hit, encodeMs: 0, cached: true });
            continue;
          }
          const t0 = performance.now();
          const rgb = await next.loadRgb();
          if (next.priority === "interactive" && next.epoch !== this.interactiveEpoch) {
            next.reject(new AppError("E_CANCELED", "superseded by newer frame", false));
            continue;
          }
          const size = 512;
          this.inputPool = preprocessRgbToNchw(rgb, size, this.inputPool ?? undefined);
          const modelPath = join(this.modelsRoot, next.modelId, "vision_encoder.onnx");
          const out = await this.manager.run(
            { modelPath, modelKey: `${next.modelId}:vision_encoder`, resourceMode: this.resourceMode },
            { pixel_values: { dtype: "float32", dims: [1, 3, size, size], data: this.inputPool } },
          );
          if (next.priority === "interactive" && next.epoch !== this.interactiveEpoch) {
            next.reject(new AppError("E_CANCELED", "superseded by newer frame", false));
            continue;
          }
          const feats0 = out.feats0!;
          const feats1 = out.feats1!;
          const feats2 = out.feats2!;
          const feats2NoMem = out.feats2_no_mem!;
          const visionPosEmbed = out.vision_pos_embed!;
          const byteSize =
            tensorBytes(feats0) +
            tensorBytes(feats1) +
            tensorBytes(feats2) +
            tensorBytes(feats2NoMem) +
            tensorBytes(visionPosEmbed);
          const embeddings: FrameEmbeddings = {
            clipId: next.clipId,
            frame: next.frame,
            modelId: next.modelId,
            feats0,
            feats1,
            feats2,
            feats2NoMem,
            visionPosEmbed,
            byteSize,
          };
          this.cache.set(embeddings);
          next.resolve({ embeddings, encodeMs: performance.now() - t0, cached: false });
        } catch (error) {
          next.reject(error instanceof Error ? error : new AppError("E_MODEL", String(error), false));
        }
      }
    } finally {
      this.active = false;
    }
  }
}
