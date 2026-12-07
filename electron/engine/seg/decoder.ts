import { join } from "node:path";
import { AppError } from "../../../shared/app-error";
import { letterboxRect, modelToSource, sourceToModel } from "../../../shared/geometry";
import type { BrushStroke, MaskBbox, MaskCandidate, PromptBox, PromptPoint } from "../../../shared/selection";
import type { InferenceManager } from "../infer/manager";
import type { ResourceMode, TensorData } from "../infer/types";
import type { EmbeddingService, FrameEmbeddings } from "./embeddings";

export interface DecodeResult {
  candidates: MaskCandidate[];
  bestIndex: number;
  highResLogits: Float32Array;
  objectScoreLogits: Float32Array;
  objectPointer: Float32Array;
  decodeMs: number;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export function computeMaskBbox(mask: Uint8Array, width: number, height: number): MaskBbox {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if ((mask[row + x] ?? 0) >= 128) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX >= minX && maxY >= minY
    ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
    : { x: 0, y: 0, width: 0, height: 0 };
}

export function quantizeMaskLogits(logits: Float32Array, width: number, height: number): { mask: Uint8Array; bbox: MaskBbox } {
  const mask = new Uint8Array(width * height);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const prob = sigmoid(logits[idx] ?? -10);
      const val = Math.max(0, Math.min(255, Math.round(prob * 255)));
      mask[idx] = val;
      if (val >= 128) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  const bbox: MaskBbox =
    maxX >= minX && maxY >= minY
      ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
      : { x: 0, y: 0, width: 0, height: 0 };
  return { mask, bbox };
}

export function applyBrushStrokes(
  mask: Uint8Array,
  maskWidth: number,
  maskHeight: number,
  strokes: BrushStroke[],
  sourceWidth: number,
  sourceHeight: number,
  modelSize = 512,
): void {
  if (strokes.length === 0) return;
  const box = letterboxRect(sourceWidth, sourceHeight, modelSize);
  const scaleToMaskX = maskWidth / modelSize;
  const scaleToMaskY = maskHeight / modelSize;
  const radiusScale = (box.width / sourceWidth) * scaleToMaskX;

  for (const stroke of strokes) {
    const value = stroke.mode === "add" ? 255 : 0;
    const r = Math.max(1, Math.round(stroke.radiusPx * radiusScale));
    const r2 = r * r;
    for (const pt of stroke.points) {
      const mp = sourceToModel(pt.x, pt.y, sourceWidth, sourceHeight, modelSize);
      const cx = Math.round(mp.x * scaleToMaskX);
      const cy = Math.round(mp.y * scaleToMaskY);
      const y0 = Math.max(0, cy - r);
      const y1 = Math.min(maskHeight - 1, cy + r);
      const x0 = Math.max(0, cx - r);
      const x1 = Math.min(maskWidth - 1, cx + r);
      for (let y = y0; y <= y1; y += 1) {
        const dy = y - cy;
        for (let x = x0; x <= x1; x += 1) {
          const dx = x - cx;
          if (dx * dx + dy * dy <= r2) {
            mask[y * maskWidth + x] = value;
          }
        }
      }
    }
  }
}

export function applyStrokesToLogits(
  logits: Float32Array,
  maskWidth: number,
  maskHeight: number,
  strokes: BrushStroke[],
  sourceWidth: number,
  sourceHeight: number,
  modelSize = 512,
): void {
  if (strokes.length === 0) return;
  const box = letterboxRect(sourceWidth, sourceHeight, modelSize);
  const scaleToMaskX = maskWidth / modelSize;
  const scaleToMaskY = maskHeight / modelSize;
  const radiusScale = (box.width / sourceWidth) * scaleToMaskX;

  for (const stroke of strokes) {
    const value = stroke.mode === "add" ? 6 : -6;
    const r = Math.max(1, Math.round(stroke.radiusPx * radiusScale));
    const r2 = r * r;
    for (const pt of stroke.points) {
      const mp = sourceToModel(pt.x, pt.y, sourceWidth, sourceHeight, modelSize);
      const cx = Math.round(mp.x * scaleToMaskX);
      const cy = Math.round(mp.y * scaleToMaskY);
      const y0 = Math.max(0, cy - r);
      const y1 = Math.min(maskHeight - 1, cy + r);
      const x0 = Math.max(0, cx - r);
      const x1 = Math.min(maskWidth - 1, cx + r);
      for (let y = y0; y <= y1; y += 1) {
        const dy = y - cy;
        for (let x = x0; x <= x1; x += 1) {
          const dx = x - cx;
          if (dx * dx + dy * dy <= r2) {
            logits[y * maskWidth + x] = value;
          }
        }
      }
    }
  }
}

export function samplePositiveAnchorFromMask(
  mask: Uint8Array,
  maskWidth: number,
  maskHeight: number,
  sourceWidth: number,
  sourceHeight: number,
  excludePoints: PromptPoint[] = [],
  modelSize = 512,
): PromptPoint | null {
  const negModel = excludePoints
    .filter((pt) => pt.label === 0)
    .map((pt) => sourceToModel(pt.x, pt.y, sourceWidth, sourceHeight, modelSize));
  let bestX = -1;
  let bestY = -1;
  let bestScore = -1;
  const step = Math.max(1, Math.floor(Math.min(maskWidth, maskHeight) / 64));
  for (let y = 0; y < maskHeight; y += step) {
    for (let x = 0; x < maskWidth; x += step) {
      if ((mask[y * maskWidth + x] ?? 0) < 200) continue;
      const mx = ((x + 0.5) * modelSize) / maskWidth;
      const my = ((y + 0.5) * modelSize) / maskHeight;
      let minDist = Number.POSITIVE_INFINITY;
      for (const neg of negModel) {
        const dx = mx - neg.x;
        const dy = my - neg.y;
        const d = dx * dx + dy * dy;
        if (d < minDist) minDist = d;
      }
      if (minDist > bestScore) {
        bestScore = minDist;
        bestX = mx;
        bestY = my;
      }
    }
  }
  if (bestX < 0 || bestY < 0) return null;
  const src = modelToSource(bestX, bestY, sourceWidth, sourceHeight, modelSize);
  return {
    x: Math.max(0, Math.min(sourceWidth, src.x)),
    y: Math.max(0, Math.min(sourceHeight, src.y)),
    label: 1,
  };
}

export function buildPromptTensors(
  points: PromptPoint[],
  box: PromptBox | null | undefined,
  sourceWidth: number,
  sourceHeight: number,
  modelSize = 512,
  allowEmpty = false,
): { inputPoints: Float32Array; inputLabels: Int32Array; count: number } {
  const coords: number[] = [];
  const labels: number[] = [];
  if (box) {
    const tl = sourceToModel(Math.min(box.x1, box.x2), Math.min(box.y1, box.y2), sourceWidth, sourceHeight, modelSize);
    const br = sourceToModel(Math.max(box.x1, box.x2), Math.max(box.y1, box.y2), sourceWidth, sourceHeight, modelSize);
    coords.push(tl.x, tl.y, br.x, br.y);
    labels.push(2, 3);
  }
  for (const pt of points) {
    const mp = sourceToModel(pt.x, pt.y, sourceWidth, sourceHeight, modelSize);
    coords.push(mp.x, mp.y);
    labels.push(pt.label);
  }
  if (labels.length === 0) {
    if (!allowEmpty) throw new AppError("E_VALIDATION", "at least one point or box is required", false);
    return {
      inputPoints: new Float32Array([0, 0]),
      inputLabels: new Int32Array([-1]),
      count: 1,
    };
  }
  return {
    inputPoints: new Float32Array(coords),
    inputLabels: new Int32Array(labels),
    count: labels.length,
  };
}

export class MaskDecoderService {
  private hoverEpoch = 0;

  constructor(
    private manager: InferenceManager,
    private embeddings: EmbeddingService,
    private modelsRoot: string,
    private resourceMode: ResourceMode = "balanced",
  ) {}

  async decodeFromEmbeddings(
    emb: FrameEmbeddings,
    options: {
      points: PromptPoint[];
      box?: PromptBox | null;
      strokes?: BrushStroke[];
      sourceWidth: number;
      sourceHeight: number;
      conditionedFeats?: TensorData;
    },
  ): Promise<DecodeResult> {
    const t0 = performance.now();
    const { inputPoints, inputLabels, count } = buildPromptTensors(
      options.points,
      options.box,
      options.sourceWidth,
      options.sourceHeight,
      512,
      Boolean(options.conditionedFeats),
    );
    const modelPath = join(this.modelsRoot, emb.modelId, "mask_decoder.onnx");
    const out = await this.manager.run(
      { modelPath, modelKey: `${emb.modelId}:mask_decoder`, resourceMode: this.resourceMode },
      {
        feats0: emb.feats0,
        feats1: emb.feats1,
        feats2_cond: options.conditionedFeats ?? emb.feats2,
        input_points: { dtype: "float32", dims: [1, 1, count, 2], data: inputPoints },
        input_labels: { dtype: "int32", dims: [1, 1, count], data: inputLabels },
      },
    );

    const highResLogits = new Float32Array(out.high_res_mask!.data as Float32Array);
    const score = Number((out.iou?.data as Float32Array | undefined)?.[0] ?? 0);
    const quantized = quantizeMaskLogits(highResLogits, 512, 512);
    const mask = quantized.mask;
    let bbox = quantized.bbox;
    if (options.strokes && options.strokes.length > 0) {
      applyBrushStrokes(mask, 512, 512, options.strokes, options.sourceWidth, options.sourceHeight, 512);
      applyStrokesToLogits(highResLogits, 512, 512, options.strokes, options.sourceWidth, options.sourceHeight, 512);
      bbox = computeMaskBbox(mask, 512, 512);
    }

    return {
      candidates: [{ mask, width: 512, height: 512, score, bbox }],
      bestIndex: 0,
      highResLogits,
      objectScoreLogits: new Float32Array((out.object_score_logits?.data as Float32Array | undefined) ?? [0]),
      objectPointer: new Float32Array((out.object_pointer?.data as Float32Array | undefined) ?? []),
      decodeMs: performance.now() - t0,
    };
  }

  async decodeHover(options: {
    clipId: string;
    frame: number;
    x: number;
    y: number;
    sourceWidth: number;
    sourceHeight: number;
    modelId?: string;
  }): Promise<DecodeResult | null> {
    const modelId = options.modelId ?? "sam2.1-tiny-video";
    const emb = this.embeddings.cache.get(options.clipId, options.frame, modelId);
    if (!emb) return null;
    this.hoverEpoch += 1;
    const epoch = this.hoverEpoch;
    const result = await this.decodeFromEmbeddings(emb, {
      points: [{ x: options.x, y: options.y, label: 1 }],
      sourceWidth: options.sourceWidth,
      sourceHeight: options.sourceHeight,
    });
    if (epoch !== this.hoverEpoch) return null;
    return result;
  }
}
