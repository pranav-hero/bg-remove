import { letterboxRect } from "../../../shared/geometry";
import type { BrushStroke, MaskBbox } from "../../../shared/selection";
import { applyBrushStrokes } from "../seg/decoder";

export interface RoiRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HiResMaskResult {
  roi: RoiRect;
  prob: Float32Array;
  core: Uint8Array;
  trimap: Uint8Array;
}


export function computeMaskRoi(
  bbox: MaskBbox,
  maskWidth: number,
  maskHeight: number,
  sourceWidth: number,
  sourceHeight: number,
  padPx = 64,
  modelSize = 512,
): RoiRect {
  if (bbox.width <= 0 || bbox.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const box = letterboxRect(sourceWidth, sourceHeight, modelSize);
  const scaleToModelX = modelSize / maskWidth;
  const scaleToModelY = modelSize / maskHeight;
  const x0Model = bbox.x * scaleToModelX;
  const y0Model = bbox.y * scaleToModelY;
  const x1Model = (bbox.x + bbox.width) * scaleToModelX;
  const y1Model = (bbox.y + bbox.height) * scaleToModelY;

  const sx0 = Math.floor(((x0Model - box.x) / box.width) * sourceWidth - padPx);
  const sy0 = Math.floor(((y0Model - box.y) / box.height) * sourceHeight - padPx);
  const sx1 = Math.ceil(((x1Model - box.x) / box.width) * sourceWidth + padPx);
  const sy1 = Math.ceil(((y1Model - box.y) / box.height) * sourceHeight + padPx);

  const x = Math.max(0, sx0);
  const y = Math.max(0, sy0);
  const right = Math.min(sourceWidth, sx1);
  const bottom = Math.min(sourceHeight, sy1);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

export function upsampleMaskRoi(
  lowResMask: Uint8Array,
  maskWidth: number,
  maskHeight: number,
  sourceWidth: number,
  sourceHeight: number,
  roi: RoiRect,
  options?: { modelSize?: number; hairDetail?: number; strokes?: BrushStroke[] },
): HiResMaskResult {
  const modelSize = options?.modelSize ?? 512;
  let working = lowResMask;
  if (options?.strokes && options.strokes.length > 0) {
    working = new Uint8Array(lowResMask);
    applyBrushStrokes(working, maskWidth, maskHeight, options.strokes, sourceWidth, sourceHeight, modelSize);
  }

  const probabilities = new Float32Array(maskWidth * maskHeight);
  for (let i = 0; i < working.length; i += 1) {
    probabilities[i] = (working[i] ?? 0) / 255;
  }

  const count = roi.width * roi.height;
  const prob = new Float32Array(count);
  const core = new Uint8Array(count);
  const box = letterboxRect(sourceWidth, sourceHeight, modelSize);
  const mxScale = (maskWidth / modelSize) * (box.width / sourceWidth);
  const myScale = (maskHeight / modelSize) * (box.height / sourceHeight);
  const mxBias = (box.x * maskWidth) / modelSize;
  const myBias = (box.y * maskHeight) / modelSize;

  const x0Arr = new Int32Array(roi.width);
  const x1Arr = new Int32Array(roi.width);
  const fxArr = new Float32Array(roi.width);
  for (let rx = 0; rx < roi.width; rx += 1) {
    const sx = roi.x + rx + 0.5;
    const mx = sx * mxScale + mxBias - 0.5;
    const x0 = Math.max(0, Math.min(maskWidth - 1, mx | 0));
    x0Arr[rx] = x0;
    x1Arr[rx] = Math.max(0, Math.min(maskWidth - 1, x0 + 1));
    fxArr[rx] = Math.max(0, Math.min(1, mx - x0));
  }

  for (let ry = 0; ry < roi.height; ry += 1) {
    const sy = roi.y + ry + 0.5;
    const my = sy * myScale + myBias - 0.5;
    const y0 = Math.max(0, Math.min(maskHeight - 1, Math.floor(my)));
    const y1 = Math.max(0, Math.min(maskHeight - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, my - y0));
    const row0 = y0 * maskWidth;
    const row1 = y1 * maskWidth;
    const outRow = ry * roi.width;

    for (let rx = 0; rx < roi.width; rx += 1) {
      const x0 = x0Arr[rx]!;
      const x1 = x1Arr[rx]!;
      const fx = fxArr[rx]!;
      const v00 = probabilities[row0 + x0]!;
      const v10 = probabilities[row0 + x1]!;
      const v01 = probabilities[row1 + x0]!;
      const v11 = probabilities[row1 + x1]!;
      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      const p = top + (bot - top) * fy;
      prob[outRow + rx] = p;
      core[outRow + rx] = p >= 0.5 ? 255 : 0;
    }
  }

  const radius = Math.max(2, Math.round((10 + (options?.hairDetail ?? 0.5) * 20) * (sourceHeight / 2160)));
  const trimap = generateTrimapBand(core, roi.width, roi.height, radius);
  return { roi, prob, core, trimap };
}

export function generateTrimapBand(core: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const r = Math.max(1, Math.round(radius));
  const len = width * height;
  const stride = width + 1;
  const integral = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    const previous = y * stride;
    const current = (y + 1) * stride;
    let run = 0;
    for (let x = 0; x < width; x += 1) {
      if ((core[row + x] ?? 0) >= 128) run += 1;
      integral[current + x + 1] = integral[previous + x + 1]! + run;
    }
  }

  const lefts = new Int32Array(width);
  const rights = new Int32Array(width);
  const areas = new Int32Array(width);
  for (let x = 0; x < width; x += 1) {
    lefts[x] = Math.max(0, x - r);
    rights[x] = Math.min(width, x + r + 1);
    areas[x] = rights[x]! - lefts[x]!;
  }

  const trimap = new Uint8Array(len);
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - r);
    const bottom = Math.min(height, y + r + 1);
    const topRow = top * stride;
    const bottomRow = bottom * stride;
    const outRow = y * width;
    const rowHeight = bottom - top;
    for (let x = 0; x < width; x += 1) {
      const left = lefts[x]!;
      const right = rights[x]!;
      const sum =
        integral[bottomRow + right]! -
        integral[bottomRow + left]! -
        integral[topRow + right]! +
        integral[topRow + left]!;
      if (sum === 0) continue;
      trimap[outRow + x] = sum === areas[x]! * rowHeight ? 255 : 128;
    }
  }
  return trimap;
}

export function combineObjectAlphas(
  layers: Uint8Array[],
  mode: "union" | "priority" = "union",
): Uint8Array {
  if (layers.length === 0) return new Uint8Array(0);
  const len = layers[0]!.length;
  const out = new Uint8Array(len);
  if (mode === "union") {
    for (const layer of layers) {
      for (let i = 0; i < len; i += 1) {
        const v = layer[i] ?? 0;
        if (v > (out[i] ?? 0)) out[i] = v;
      }
    }
    return out;
  }
  for (let i = 0; i < len; i += 1) {
    let picked = 0;
    for (const layer of layers) {
      const v = layer[i] ?? 0;
      if (v >= 128) {
        picked = v;
        break;
      }
      if (v > picked) picked = v;
    }
    out[i] = picked;
  }
  return out;
}
