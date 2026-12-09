import { join } from "node:path";
import { AppError } from "../../../shared/app-error";
import type { BrushStroke, PromptBox, PromptPoint } from "../../../shared/selection";
import type { InferenceManager } from "../infer/manager";
import type { ResourceMode, TensorData } from "../infer/types";
import type { MaskCacheStore } from "../masks/store";
import { applyBrushStrokes, applyStrokesToLogits, computeMaskBbox, quantizeMaskLogits } from "../seg/decoder";
import type { MaskDecoderService } from "../seg/decoder";
import type { EmbeddingService, FrameEmbeddings } from "../seg/embeddings";
import type { TrackProgress, VideoTracker } from "./tracker";

export interface TrackObjectSpec {
  objectId: string;
  promptHash: string;
  promptsByFrame: Map<number, { points: PromptPoint[]; box?: PromptBox | null; strokes: BrushStroke[] }>;
}

export interface LostEvent {
  objectId: string;
  frame: number;
  reason: "low-score" | "area-jump" | "empty";
}

export function detectHardCuts(frames: Uint8Array[], threshold = 0.35): number[] {
  const cuts: number[] = [];
  for (let i = 1; i < frames.length; i += 1) {
    const prev = frames[i - 1]!;
    const curr = frames[i]!;
    const len = Math.min(prev.length, curr.length);
    if (len === 0) continue;
    let diff = 0;
    const step = 16;
    let count = 0;
    for (let p = 0; p < len; p += step) {
      diff += Math.abs((curr[p] ?? 0) - (prev[p] ?? 0));
      count += 1;
    }
    const mae = diff / Math.max(1, count * 255);
    if (mae >= threshold) cuts.push(i);
  }
  return cuts;
}

export function computeAffectedRange(
  promptedFrames: number[],
  editFrame: number,
  direction: "forward" | "backward",
  minFrame: number,
  maxFrame: number,
): { from: number; to: number } {
  const sorted = [...new Set(promptedFrames)].sort((a, b) => a - b);
  if (direction === "forward") {
    const nextPrompt = sorted.find((f) => f > editFrame);
    return { from: editFrame, to: nextPrompt !== undefined ? nextPrompt - 1 : maxFrame };
  }
  const prevPrompt = [...sorted].reverse().find((f) => f < editFrame);
  return { from: prevPrompt !== undefined ? prevPrompt + 1 : minFrame, to: editFrame };
}

export function isObjectLost(scoreLogit: number, area: number, prevArea: number | null): LostEvent["reason"] | null {
  if (prevArea !== null && prevArea > 0 && area === 0) return "empty";
  if (scoreLogit < -2.0) return "low-score";
  if (prevArea !== null && prevArea > 20 && (area > prevArea * 3.5 || area < prevArea * 0.2)) {
    return "area-jump";
  }
  return null;
}

function transposeFeats(src: Float32Array): Float32Array {
  const out = new Float32Array(1024 * 256);
  for (let c = 0; c < 256; c += 1) {
    const cOff = c * 1024;
    for (let s = 0; s < 1024; s += 1) {
      out[s * 256 + c] = src[cOff + s] ?? 0;
    }
  }
  return out;
}

function maskArea(mask: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if ((mask[i] ?? 0) >= 128) count += 1;
  }
  return count;
}

export async function trackBidirectional(
  tracker: VideoTracker,
  options: {
    clipId: string;
    objectId: string;
    promptHash: string;
    anchorFrame: number;
    minFrame: number;
    maxFrame: number;
    sourceWidth: number;
    sourceHeight: number;
    promptsByFrame: Map<number, { points: PromptPoint[]; box?: PromptBox | null; strokes: BrushStroke[] }>;
    loadRgb: (frame: number) => Promise<Uint8Array>;
    onPhase?: (phase: "forward" | "backward", startFrame: number, endFrame: number) => Promise<void>;
    onProgress?: (progress: TrackProgress) => void;
    signal?: AbortSignal;
  },
): Promise<{ forwardFrames: number; backwardFrames: number }> {
  const totalRange = Math.max(1, options.maxFrame - options.minFrame + 1);
  await options.onPhase?.("forward", options.anchorFrame, options.maxFrame);
  const fwd = await tracker.trackRange({
    clipId: options.clipId,
    objectId: options.objectId,
    promptHash: options.promptHash,
    startFrame: options.anchorFrame,
    endFrame: options.maxFrame,
    sourceWidth: options.sourceWidth,
    sourceHeight: options.sourceHeight,
    promptsByFrame: options.promptsByFrame,
    loadRgb: options.loadRgb,
    onProgress: (p) => {
      options.onProgress?.({
        ...p,
        total: totalRange,
        etaSec: (totalRange - p.completed) / Math.max(0.01, p.fps),
      });
    },
    signal: options.signal,
  });
  let bwdFrames = 0;
  if (options.anchorFrame > options.minFrame) {
    await options.onPhase?.("backward", options.anchorFrame, options.minFrame);
    const bwd = await tracker.trackRange({
      clipId: options.clipId,
      objectId: options.objectId,
      promptHash: options.promptHash,
      startFrame: options.anchorFrame,
      endFrame: options.minFrame,
      sourceWidth: options.sourceWidth,
      sourceHeight: options.sourceHeight,
      promptsByFrame: options.promptsByFrame,
      loadRgb: options.loadRgb,
      onProgress: (p) => {
        const overall = Math.min(totalRange, fwd.frames + Math.max(0, p.completed - 1));
        options.onProgress?.({
          ...p,
          completed: overall,
          total: totalRange,
          etaSec: (totalRange - overall) / Math.max(0.01, p.fps),
        });
      },
      signal: options.signal,
    });
    bwdFrames = bwd.frames;
  }
  return { forwardFrames: fwd.frames, backwardFrames: bwdFrames };
}

export async function trackMultiObject(options: {
  manager: InferenceManager;
  embeddings: EmbeddingService;
  decoder: MaskDecoderService;
  maskStore: MaskCacheStore;
  modelsRoot: string;
  resourceMode?: ResourceMode;
  clipId: string;
  objects: TrackObjectSpec[];
  startFrame: number;
  endFrame: number;
  sourceWidth: number;
  sourceHeight: number;
  loadRgb: (frame: number) => Promise<Uint8Array>;
  stopOnLost?: boolean;
  onLost?: (event: LostEvent) => void;
  signal?: AbortSignal;
}): Promise<{ elapsedMs: number; framesProcessed: number }> {
  const modelId = "sam2.1-tiny-video";
  const mode = options.resourceMode ?? "balanced";
  const step = options.endFrame >= options.startFrame ? 1 : -1;
  const total = Math.abs(options.endFrame - options.startFrame) + 1;
  const banks = new Map<string, Array<{ frame: number; tokens: Float32Array; pos: Float32Array; pointer: Float32Array }>>();
  const prevAreas = new Map<string, number>();
  const stoppedObjects = new Set<string>();
  const memBuf = new Float32Array(7232 * 64);
  const posBuf = new Float32Array(7232 * 64);
  const diffsBuf = new Float32Array(16);
  const t0 = performance.now();

  for (let i = 0; i < total; i += 1) {
    if (options.signal?.aborted) throw new AppError("E_CANCELED", "multi-object track canceled", false);
    const frame = options.startFrame + i * step;
    const embRes = await options.embeddings.prepareFrame(options.clipId, frame, () => options.loadRgb(frame), {
      modelId,
      priority: "tracking",
    });
    const emb: FrameEmbeddings = embRes.embeddings;

    for (const obj of options.objects) {
      if (stoppedObjects.has(obj.objectId)) continue;
      const prompt = obj.promptsByFrame.get(frame);
      const bank = banks.get(obj.objectId) ?? [];
      banks.set(obj.objectId, bank);

      let lowResMask: Uint8Array;
      let maskWidth = 256;
      let maskHeight = 256;
      let bbox: { x: number; y: number; width: number; height: number };
      let score: number;
      let highResLogits: Float32Array;
      let scoreLogit: number;
      let pointer: Float32Array;

      if (prompt && (prompt.points.length > 0 || prompt.box)) {
        const decoded = await options.decoder.decodeFromEmbeddings(emb, {
          points: prompt.points,
          box: prompt.box,
          strokes: prompt.strokes,
          sourceWidth: options.sourceWidth,
          sourceHeight: options.sourceHeight,
        });
        const best = decoded.candidates[decoded.bestIndex]!;
        lowResMask = best.mask;
        maskWidth = best.width;
        maskHeight = best.height;
        bbox = best.bbox;
        score = best.score;
        highResLogits = decoded.highResLogits;
        scoreLogit = decoded.objectScoreLogits[0] ?? 0;
        pointer = decoded.objectPointer;
      } else if (bank.length > 0) {
        memBuf.fill(0);
        posBuf.fill(0);
        const recent = bank.slice(-7);
        for (let r = 0; r < recent.length; r += 1) {
          memBuf.set(recent[r]!.tokens, r * 1024 * 64);
          posBuf.set(recent[r]!.pos, r * 1024 * 64);
        }
        const ptrs = bank.slice(-16);
        diffsBuf.fill(0);
        for (let p = 0; p < ptrs.length; p += 1) {
          diffsBuf[p] = Math.min(1, Math.abs(frame - ptrs[p]!.frame) / 16);
        }
        const tpos = await options.manager.run(
          { modelPath: join(options.modelsRoot, modelId, "pointer_tpos.onnx"), modelKey: `${modelId}:pointer_tpos`, resourceMode: mode },
          { normalized_diffs: { dtype: "float32", dims: [16], data: diffsBuf } },
        );
        const pPos = tpos.pointer_pos!.data as Float32Array;
        const ptrBase = 7 * 1024 * 64;
        for (let p = 0; p < ptrs.length; p += 1) {
          memBuf.set(ptrs[p]!.pointer.subarray(0, 256), ptrBase + p * 256);
          for (let sub = 0; sub < 4; sub += 1) {
            posBuf.set(pPos.subarray(p * 64, p * 64 + 64), ptrBase + p * 256 + sub * 64);
          }
        }
        const attn = await options.manager.run(
          { modelPath: join(options.modelsRoot, modelId, "memory_attention.onnx"), modelKey: `${modelId}:memory_attention`, resourceMode: mode },
          {
            current_vision_features: { dtype: "float32", dims: [1024, 1, 256], data: transposeFeats(emb.feats2NoMem.data as Float32Array) },
            current_vision_position_embeddings: { dtype: "float32", dims: [1024, 1, 256], data: transposeFeats(emb.visionPosEmbed.data as Float32Array) },
            memory: { dtype: "float32", dims: [7232, 1, 64], data: memBuf },
            memory_pos: { dtype: "float32", dims: [7232, 1, 64], data: posBuf },
          },
        );
        const conditioned: TensorData = attn.conditioned_feats!;
        const mdOut = await options.manager.run(
          { modelPath: join(options.modelsRoot, modelId, "mask_decoder.onnx"), modelKey: `${modelId}:mask_decoder`, resourceMode: mode },
          {
            feats0: emb.feats0,
            feats1: emb.feats1,
            feats2_cond: conditioned,
            input_points: { dtype: "float32", dims: [1, 1, 1, 2], data: new Float32Array([0, 0]) },
            input_labels: { dtype: "int32", dims: [1, 1, 1], data: new Int32Array([-1]) },
          },
        );
        highResLogits = new Float32Array(mdOut.high_res_mask!.data as Float32Array);
        const q = quantizeMaskLogits(highResLogits, 512, 512);
        if (prompt?.strokes && prompt.strokes.length > 0) {
          applyBrushStrokes(q.mask, 512, 512, prompt.strokes, options.sourceWidth, options.sourceHeight, 512);
          applyStrokesToLogits(highResLogits, 512, 512, prompt.strokes, options.sourceWidth, options.sourceHeight, 512);
          q.bbox = computeMaskBbox(q.mask, 512, 512);
        }
        lowResMask = q.mask;
        maskWidth = 512;
        maskHeight = 512;
        bbox = q.bbox;
        score = Number((mdOut.iou?.data as Float32Array | undefined)?.[0] ?? 0);
        scoreLogit = (mdOut.object_score_logits?.data as Float32Array | undefined)?.[0] ?? 0;
        pointer = new Float32Array((mdOut.object_pointer?.data as Float32Array | undefined) ?? []);
      } else {
        continue;
      }

      const area = maskArea(lowResMask);
      const lostReason = isObjectLost(scoreLogit, area, prevAreas.get(obj.objectId) ?? null);
      if (lostReason) {
        options.onLost?.({ objectId: obj.objectId, frame, reason: lostReason });
        if (options.stopOnLost ?? true) {
          stoppedObjects.add(obj.objectId);
          continue;
        }
      }
      prevAreas.set(obj.objectId, area);

      const memOut = await options.manager.run(
        { modelPath: join(options.modelsRoot, modelId, "memory_encoder.onnx"), modelKey: `${modelId}:memory_encoder`, resourceMode: mode },
        {
          feats2: emb.feats2,
          high_res_mask: { dtype: "float32", dims: [1, 1, 512, 512], data: highResLogits },
          object_score_logits: { dtype: "float32", dims: [1, 1], data: new Float32Array([scoreLogit]) },
          binarize: { dtype: "float32", dims: [], data: new Float32Array([prompt ? 1 : 0]) },
        },
      );
      bank.push({
        frame,
        tokens: new Float32Array(memOut.memory_tokens!.data as Float32Array),
        pos: new Float32Array(memOut.memory_pos!.data as Float32Array),
        pointer,
      });
      if (bank.length > 16) bank.splice(1, 1);

      options.maskStore.write(options.clipId, obj.objectId, {
        frame,
        width: maskWidth,
        height: maskHeight,
        bbox,
        score,
        state: prompt ? "prompted" : "tracked",
        modelId,
        promptHash: obj.promptHash,
        mask: lowResMask,
      });
    }
  }
  return { elapsedMs: performance.now() - t0, framesProcessed: total };
}
