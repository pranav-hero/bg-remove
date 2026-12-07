import { join } from "node:path";
import type { RefineSettings } from "../../../shared/refine-params";
import type { InferenceManager } from "../infer/manager";
import type { ResourceMode } from "../infer/types";
import { preprocessRgbToNchw } from "../seg/embeddings";
import { applyEdgeOps, guidedFilterAlpha } from "./edge-ops";
import type { HiResMaskResult, RoiRect } from "./geometry";

export interface MattingResult {
  alpha: Float32Array;
  roi: RoiRect;
  tierUsed: "fast" | "balanced" | "best";
  mattingMs: number;
  warnings: number;
}

function resizeRgbBilinear(
  srcRgb: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  roi: RoiRect,
  dstSize: number,
  outRgb?: Uint8Array,
): Uint8Array {
  const dst = outRgb && outRgb.length === dstSize * dstSize * 3 ? outRgb : new Uint8Array(dstSize * dstSize * 3);
  const scaleX = roi.width / dstSize;
  const scaleY = roi.height / dstSize;

  for (let dy = 0; dy < dstSize; dy += 1) {
    const sy = roi.y + (dy + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcHeight - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(srcHeight - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));

    for (let dx = 0; dx < dstSize; dx += 1) {
      const sx = roi.x + (dx + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcWidth - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(srcWidth - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));

      const i00 = (y0 * srcWidth + x0) * 3;
      const i10 = (y0 * srcWidth + x1) * 3;
      const i01 = (y1 * srcWidth + x0) * 3;
      const i11 = (y1 * srcWidth + x1) * 3;
      const outIdx = (dy * dstSize + dx) * 3;

      for (let c = 0; c < 3; c += 1) {
        const top = srcRgb[i00 + c]! + (srcRgb[i10 + c]! - srcRgb[i00 + c]!) * fx;
        const bot = srcRgb[i01 + c]! + (srcRgb[i11 + c]! - srcRgb[i01 + c]!) * fx;
        dst[outIdx + c] = Math.round(top + (bot - top) * fy);
      }
    }
  }
  return dst;
}

function resizeAlphaFromLogits(logits: Float32Array, modelSize: number, roiW: number, roiH: number): Float32Array {
  const out = new Float32Array(roiW * roiH);
  const scaleX = modelSize / roiW;
  const scaleY = modelSize / roiH;

  for (let y = 0; y < roiH; y += 1) {
    const my = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(modelSize - 1, Math.floor(my)));
    const y1 = Math.max(0, Math.min(modelSize - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, my - y0));
    const row0 = y0 * modelSize;
    const row1 = y1 * modelSize;

    for (let x = 0; x < roiW; x += 1) {
      const mx = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(modelSize - 1, Math.floor(mx)));
      const x1 = Math.max(0, Math.min(modelSize - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, mx - x0));
      const top = logits[row0 + x0]! + (logits[row0 + x1]! - logits[row0 + x0]!) * fx;
      const bot = logits[row1 + x0]! + (logits[row1 + x1]! - logits[row1 + x0]!) * fx;
      const logit = top + (bot - top) * fy;
      out[y * roiW + x] = 1 / (1 + Math.exp(-logit));
    }
  }
  return out;
}

export function mergeBandMatte(
  maskResult: HiResMaskResult,
  mattedRoi: Float32Array,
  otherCores?: Uint8Array,
): Float32Array {
  const len = maskResult.prob.length;
  const out = new Float32Array(len);
  const trimap = maskResult.trimap;

  let coreCount = 0;
  let coreSum = 0;
  for (let i = 0; i < len; i += 1) {
    if (trimap[i] === 255) {
      coreCount += 1;
      coreSum += mattedRoi[i]!;
    }
  }
  const disagree = coreCount > 0 && coreSum / coreCount < 0.15;

  for (let i = 0; i < len; i += 1) {
    const t = trimap[i]!;
    if (t === 255) {
      out[i] = 1;
    } else if (t === 0) {
      out[i] = 0;
    } else if (otherCores && (otherCores[i] ?? 0) >= 128) {
      out[i] = 0;
    } else {
      out[i] = disagree ? maskResult.prob[i]! : mattedRoi[i]!;
    }
  }
  return out;
}

export class MattingService {
  private rgbPool: Uint8Array | null = null;
  private nchwPool: Float32Array | null = null;
  warnings = 0;

  constructor(
    private manager: InferenceManager,
    private modelsRoot: string,
    private resourceMode: ResourceMode = "balanced",
  ) {}

  async refineRoi(
    sourceRgb: Uint8Array,
    sourceWidth: number,
    sourceHeight: number,
    maskResult: HiResMaskResult,
    settings: RefineSettings,
    otherCores?: Uint8Array,
  ): Promise<MattingResult> {
    const t0 = performance.now();
    const { roi } = maskResult;
    if (roi.width <= 0 || roi.height <= 0) {
      return { alpha: new Float32Array(0), roi, tierUsed: settings.tier, mattingMs: 0, warnings: this.warnings };
    }

    let baseAlpha = new Float32Array(maskResult.prob);
    let tierUsed: "fast" | "balanced" | "best" = settings.tier;

    if (settings.tier === "best") {
      try {
        const modelSize = 1024;
        this.rgbPool = resizeRgbBilinear(sourceRgb, sourceWidth, sourceHeight, roi, modelSize, this.rgbPool ?? undefined);
        this.nchwPool = preprocessRgbToNchw(this.rgbPool, modelSize, this.nchwPool ?? undefined);
        const modelPath = join(this.modelsRoot, "birefnet-lite", "model_fp16.onnx");
        const providers: Array<"dml" | "coreml" | "cpu"> =
          process.platform === "win32" ? ["dml", "cpu"] : process.platform === "darwin" ? ["coreml", "cpu"] : ["cpu"];
        const out = await this.manager.run(
          {
            modelPath,
            modelKey: "birefnet-lite:matting",
            providers,
            resourceMode: this.resourceMode,
          },
          { input_image: { dtype: "float32", dims: [1, 3, modelSize, modelSize], data: this.nchwPool } },
        );
        const matted = resizeAlphaFromLogits(out.output_image!.data as Float32Array, modelSize, roi.width, roi.height);
        baseAlpha = mergeBandMatte(maskResult, matted, otherCores) as Float32Array<ArrayBuffer>;
      } catch {
        this.warnings += 1;
        tierUsed = "fast";
      }
    } else if (settings.tier === "balanced" && settings.hairDetail > 0) {
      const guided = guidedFilterAlpha(
        sourceRgb,
        maskResult.prob,
        maskResult.trimap,
        roi.x,
        roi.y,
        roi.width,
        roi.height,
        sourceWidth,
        settings.hairDetail,
      );
      baseAlpha = mergeBandMatte(maskResult, guided, otherCores) as Float32Array<ArrayBuffer>;
    }

    const edged = applyEdgeOps(baseAlpha, roi.width, roi.height, sourceHeight, settings.edge);

    return {
      alpha: edged,
      roi,
      tierUsed,
      mattingMs: performance.now() - t0,
      warnings: this.warnings,
    };
  }
}
