import { join } from "node:path";
import { AppError } from "../../../shared/app-error";
import type { BrushStroke, PromptBox, PromptPoint } from "../../../shared/selection";
import type { InferenceManager } from "../infer/manager";
import type { ResourceMode, TensorData } from "../infer/types";
import type { MaskCacheStore } from "../masks/store";
import { quantizeMaskLogits, applyBrushStrokes } from "../seg/decoder";
import type { MaskDecoderService } from "../seg/decoder";
import type { EmbeddingService, FrameEmbeddings } from "../seg/embeddings";

interface MemoryEntry {
  frame: number;
  tokens: Float32Array;
  pos: Float32Array;
  pointer: Float32Array;
  prompted: boolean;
}

export interface TrackProgress {
  frame: number;
  completed: number;
  total: number;
  fps: number;
  etaSec: number;
  inferenceIdlePct: number;
}

export interface TrackForwardOptions {
  clipId: string;
  objectId: string;
  modelId?: string;
  promptHash: string;
  startFrame: number;
  endFrame: number;
  sourceWidth: number;
  sourceHeight: number;
  promptsByFrame: Map<number, { points: PromptPoint[]; box?: PromptBox | null; strokes: BrushStroke[] }>;
  loadRgb: (frame: number) => Promise<Uint8Array>;
  onProgress?: (progress: TrackProgress) => void;
  signal?: AbortSignal;
}

function transposeFeatsToSeq(src: Float32Array): Float32Array {
  const out = new Float32Array(1024 * 256);
  for (let c = 0; c < 256; c += 1) {
    const cOff = c * 1024;
    for (let s = 0; s < 1024; s += 1) {
      out[s * 256 + c] = src[cOff + s] ?? 0;
    }
  }
  return out;
}

export class VideoTracker {
  private memBuf = new Float32Array(7232 * 64);
  private posBuf = new Float32Array(7232 * 64);
  private diffsBuf = new Float32Array(16);

  constructor(
    private manager: InferenceManager,
    private embeddings: EmbeddingService,
    private decoder: MaskDecoderService,
    private maskStore: MaskCacheStore,
    private modelsRoot: string,
    private resourceMode: ResourceMode = "balanced",
  ) {}

  private async encodeMemory(
    modelId: string,
    emb: FrameEmbeddings,
    highResLogits: Float32Array,
    objectScoreLogits: Float32Array,
    prompted: boolean,
  ): Promise<{ tokens: Float32Array; pos: Float32Array }> {
    const modelPath = join(this.modelsRoot, modelId, "memory_encoder.onnx");
    const out = await this.manager.run(
      { modelPath, modelKey: `${modelId}:memory_encoder`, resourceMode: this.resourceMode },
      {
        feats2: emb.feats2,
        high_res_mask: { dtype: "float32", dims: [1, 1, 512, 512], data: highResLogits },
        object_score_logits: { dtype: "float32", dims: [1, 1], data: new Float32Array([objectScoreLogits[0] ?? 0]) },
        binarize: { dtype: "float32", dims: [], data: new Float32Array([prompted ? 1 : 0]) },
      },
    );
    return {
      tokens: new Float32Array(out.memory_tokens!.data as Float32Array),
      pos: new Float32Array(out.memory_pos!.data as Float32Array),
    };
  }

  private async conditionFeatures(modelId: string, emb: FrameEmbeddings, bank: MemoryEntry[], currentFrame: number): Promise<TensorData> {
    this.memBuf.fill(0);
    this.posBuf.fill(0);
    const recent = bank.slice(-7);
    for (let i = 0; i < recent.length; i += 1) {
      const entry = recent[i]!;
      this.memBuf.set(entry.tokens, i * 1024 * 64);
      this.posBuf.set(entry.pos, i * 1024 * 64);
    }

    const ptrs = bank.slice(-16);
    this.diffsBuf.fill(0);
    for (let i = 0; i < ptrs.length; i += 1) {
      this.diffsBuf[i] = Math.min(1, Math.abs(currentFrame - ptrs[i]!.frame) / 16);
    }
    const tposOut = await this.manager.run(
      { modelPath: join(this.modelsRoot, modelId, "pointer_tpos.onnx"), modelKey: `${modelId}:pointer_tpos`, resourceMode: this.resourceMode },
      { normalized_diffs: { dtype: "float32", dims: [16], data: this.diffsBuf } },
    );
    const pointerPos = tposOut.pointer_pos!.data as Float32Array;
    const ptrBase = 7 * 1024 * 64;
    for (let i = 0; i < ptrs.length; i += 1) {
      const entry = ptrs[i]!;
      const pOff = ptrBase + i * 4 * 64;
      this.memBuf.set(entry.pointer.subarray(0, 256), pOff);
      for (let sub = 0; sub < 4; sub += 1) {
        this.posBuf.set(pointerPos.subarray(i * 64, i * 64 + 64), pOff + sub * 64);
      }
    }

    const attnOut = await this.manager.run(
      { modelPath: join(this.modelsRoot, modelId, "memory_attention.onnx"), modelKey: `${modelId}:memory_attention`, resourceMode: this.resourceMode },
      {
        current_vision_features: {
          dtype: "float32",
          dims: [1024, 1, 256],
          data: transposeFeatsToSeq(emb.feats2NoMem.data as Float32Array),
        },
        current_vision_position_embeddings: {
          dtype: "float32",
          dims: [1024, 1, 256],
          data: transposeFeatsToSeq(emb.visionPosEmbed.data as Float32Array),
        },
        memory: { dtype: "float32", dims: [7232, 1, 64], data: this.memBuf },
        memory_pos: { dtype: "float32", dims: [7232, 1, 64], data: this.posBuf },
      },
    );
    return attnOut.conditioned_feats!;
  }

  async trackRange(options: TrackForwardOptions): Promise<{ frames: number; inferenceIdlePct: number }> {
    const modelId = options.modelId ?? "sam2.1-tiny-video";
    const step = options.endFrame >= options.startFrame ? 1 : -1;
    const total = Math.abs(options.endFrame - options.startFrame) + 1;
    const bank: MemoryEntry[] = [];
    const startedAt = performance.now();
    let inferMsTotal = 0;
    let prefetched: Promise<{ embeddings: FrameEmbeddings }> | null = null;
    let completed = 0;

    const getEmb = (frame: number) =>
      this.embeddings.prepareFrame(options.clipId, frame, () => options.loadRgb(frame), {
        modelId,
        priority: "tracking",
      });

    for (let i = 0; i < total; i += 1) {
      if (options.signal?.aborted) {
        throw new AppError("E_CANCELED", "tracking canceled", false);
      }
      const frame = options.startFrame + i * step;
      const embRes = prefetched ? await prefetched : await getEmb(frame);
      if (i + 1 < total) {
        const nextFrame = options.startFrame + (i + 1) * step;
        prefetched = getEmb(nextFrame);
      } else {
        prefetched = null;
      }

      const tInfer0 = performance.now();
      const prompt = options.promptsByFrame.get(frame);
      let highResLogits: Float32Array;
      let objectScoreLogits: Float32Array;
      let objectPointer: Float32Array;
      let lowResMask: Uint8Array;
      let bbox: { x: number; y: number; width: number; height: number };
      let score: number;

      if (prompt && (prompt.points.length > 0 || prompt.box)) {
        const decoded = await this.decoder.decodeFromEmbeddings(embRes.embeddings, {
          points: prompt.points,
          box: prompt.box,
          strokes: prompt.strokes,
          sourceWidth: options.sourceWidth,
          sourceHeight: options.sourceHeight,
        });
        const best = decoded.candidates[decoded.bestIndex]!;
        lowResMask = best.mask;
        bbox = best.bbox;
        score = best.score;
        highResLogits = decoded.highResLogits;
        objectScoreLogits = decoded.objectScoreLogits;
        objectPointer = decoded.objectPointer;
      } else if (bank.length > 0) {
        const conditioned = await this.conditionFeatures(modelId, embRes.embeddings, bank, frame);
        const mdOut = await this.manager.run(
          { modelPath: join(this.modelsRoot, modelId, "mask_decoder.onnx"), modelKey: `${modelId}:mask_decoder`, resourceMode: this.resourceMode },
          {
            feats0: embRes.embeddings.feats0,
            feats1: embRes.embeddings.feats1,
            feats2_cond: conditioned,
            input_points: { dtype: "float32", dims: [1, 1, 1, 2], data: new Float32Array([0, 0]) },
            input_labels: { dtype: "int32", dims: [1, 1, 1], data: new Int32Array([-1]) },
          },
        );
        const q = quantizeMaskLogits(mdOut.low_res_mask!.data as Float32Array, 256, 256);
        if (prompt?.strokes && prompt.strokes.length > 0) {
          applyBrushStrokes(q.mask, 256, 256, prompt.strokes, options.sourceWidth, options.sourceHeight, 512);
        }
        lowResMask = q.mask;
        bbox = q.bbox;
        score = Number((mdOut.iou?.data as Float32Array | undefined)?.[0] ?? 0);
        highResLogits = new Float32Array(mdOut.high_res_mask!.data as Float32Array);
        objectScoreLogits = new Float32Array((mdOut.object_score_logits?.data as Float32Array | undefined) ?? [0]);
        objectPointer = new Float32Array((mdOut.object_pointer?.data as Float32Array | undefined) ?? []);
      } else {
        const existing = this.maskStore.read(options.clipId, options.objectId, frame);
        if (existing) {
          const rebuilt = new Float32Array(512 * 512);
          for (let y = 0; y < 512; y += 1) {
            for (let x = 0; x < 512; x += 1) {
              const v = existing.mask[Math.floor(y / 2) * 256 + Math.floor(x / 2)] ?? 0;
              rebuilt[y * 512 + x] = v >= 128 ? 6 : -6;
            }
          }
          const mem = await this.encodeMemory(modelId, embRes.embeddings, rebuilt, new Float32Array([6]), true);
          bank.push({ frame, tokens: mem.tokens, pos: mem.pos, pointer: new Float32Array(256), prompted: true });
          completed += 1;
          continue;
        }
        throw new AppError("E_VALIDATION", `no prompt or cached mask at start frame ${frame}`, false);
      }

      const mem = await this.encodeMemory(modelId, embRes.embeddings, highResLogits, objectScoreLogits, Boolean(prompt));
      bank.push({ frame, tokens: mem.tokens, pos: mem.pos, pointer: objectPointer, prompted: Boolean(prompt) });
      if (bank.length > 16) {
        const firstPrompted = bank.findIndex((entry) => entry.prompted);
        const dropIndex = firstPrompted === 0 ? 1 : 0;
        bank.splice(dropIndex, 1);
      }
      inferMsTotal += performance.now() - tInfer0;

      this.maskStore.write(options.clipId, options.objectId, {
        frame,
        width: 256,
        height: 256,
        bbox,
        score,
        state: prompt ? "prompted" : "tracked",
        modelId,
        promptHash: options.promptHash,
        mask: lowResMask,
        brushStrokes: prompt?.strokes,
        sourceWidth: options.sourceWidth,
        sourceHeight: options.sourceHeight,
      });

      completed += 1;
      const elapsedSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
      const fps = completed / elapsedSec;
      const etaSec = (total - completed) / Math.max(0.01, fps);
      const totalMs = performance.now() - startedAt;
      const inferenceIdlePct = Math.max(0, ((totalMs - inferMsTotal) / Math.max(1, totalMs)) * 100);
      options.onProgress?.({ frame, completed, total, fps, etaSec, inferenceIdlePct });
    }

    const totalMs = Math.max(1, performance.now() - startedAt);
    return { frames: completed, inferenceIdlePct: Math.max(0, ((totalMs - inferMsTotal) / totalMs) * 100) };
  }
}
