import type { EdgeParams } from "../../../shared/refine-params";

function boxBlurH(src: Float32Array, dst: Float32Array, width: number, height: number, radius: number): void {
  const r = Math.max(1, radius);
  const inv = 1 / (r * 2 + 1);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let kx = -r; kx <= r; kx += 1) {
      const cx = kx < 0 ? 0 : kx >= width ? width - 1 : kx;
      sum += src[row + cx]!;
    }
    for (let x = 0; x < width; x += 1) {
      dst[row + x] = sum * inv;
      const addX = x + r + 1 < width ? x + r + 1 : width - 1;
      const subX = x - r >= 0 ? x - r : 0;
      sum += src[row + addX]! - src[row + subX]!;
    }
  }
}

function boxBlurV(src: Float32Array, dst: Float32Array, width: number, height: number, radius: number): void {
  const r = Math.max(1, radius);
  const inv = 1 / (r * 2 + 1);
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let ky = -r; ky <= r; ky += 1) {
      const cy = ky < 0 ? 0 : ky >= height ? height - 1 : ky;
      sum += src[cy * width + x]!;
    }
    for (let y = 0; y < height; y += 1) {
      dst[y * width + x] = sum * inv;
      const addY = y + r + 1 < height ? y + r + 1 : height - 1;
      const subY = y - r >= 0 ? y - r : 0;
      sum += src[addY * width + x]! - src[subY * width + x]!;
    }
  }
}

function gaussianApprox(buf: Float32Array, width: number, height: number, radiusPx: number): Float32Array {
  const r = Math.round(radiusPx);
  if (r <= 0) return buf;
  const tmp = new Float32Array(buf.length);
  const out = new Float32Array(buf);
  const passR = Math.max(1, Math.round(r * 0.5));
  for (let p = 0; p < 2; p += 1) {
    boxBlurH(out, tmp, width, height, passR);
    boxBlurV(tmp, out, width, height, passR);
  }
  return out;
}

function morphFloat(src: Float32Array, width: number, height: number, radius: number, dilate: boolean): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const x0 = x - r >= 0 ? x - r : 0;
      const x1 = x + r < width ? x + r : width - 1;
      let acc = src[row + x0]!;
      if (dilate) {
        for (let kx = x0 + 1; kx <= x1; kx += 1) {
          const v = src[row + kx]!;
          if (v > acc) acc = v;
        }
      } else {
        for (let kx = x0 + 1; kx <= x1; kx += 1) {
          const v = src[row + kx]!;
          if (v < acc) acc = v;
        }
      }
      tmp[row + x] = acc;
    }
  }

  for (let y = 0; y < height; y += 1) {
    const y0 = y - r >= 0 ? y - r : 0;
    const y1 = y + r < height ? y + r : height - 1;
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = tmp[y0 * width + x]!;
      if (dilate) {
        for (let ky = y0 + 1; ky <= y1; ky += 1) {
          const v = tmp[ky * width + x]!;
          if (v > acc) acc = v;
        }
      } else {
        for (let ky = y0 + 1; ky <= y1; ky += 1) {
          const v = tmp[ky * width + x]!;
          if (v < acc) acc = v;
        }
      }
      out[row + x] = acc;
    }
  }
  return out;
}

export function applyEdgeOps(
  alpha: Float32Array,
  width: number,
  height: number,
  sourceHeight: number,
  params: EdgeParams,
): Float32Array {
  const scale = Math.max(0.1, sourceHeight / 2160);
  let work: Float32Array = new Float32Array(alpha);

  const shrinkPx = Math.round(Math.abs(params.shrinkGrowPx) * scale);
  if (shrinkPx > 0) {
    work = morphFloat(work, width, height, shrinkPx, params.shrinkGrowPx > 0);
  }

  const featherPx = params.featherPx * scale;
  if (featherPx >= 0.5) {
    work = gaussianApprox(work, width, height, featherPx);
  }

  if (params.softness !== 0) {
    const gamma = Math.pow(2, -params.softness);
    for (let i = 0; i < work.length; i += 1) {
      const v = work[i]!;
      work[i] = v <= 0 ? 0 : v >= 1 ? 1 : Math.pow(v, gamma);
    }
  }

  const black = Math.max(0, Math.min(0.99, params.clipBlack));
  const white = Math.max(black + 0.01, Math.min(1, params.clipWhite));
  if (black > 0 || white < 1) {
    const invSpan = 1 / (white - black);
    for (let i = 0; i < work.length; i += 1) {
      const v = (work[i]! - black) * invSpan;
      work[i] = v <= 0 ? 0 : v >= 1 ? 1 : v;
    }
  }

  const smoothPx = params.smoothPx * scale;
  if (smoothPx >= 0.5) {
    work = gaussianApprox(work, width, height, smoothPx);
  }

  return work;
}

function boxMean(src: Float32Array, width: number, height: number, radius: number, tmp: Float32Array, dst: Float32Array): void {
  boxBlurH(src, tmp, width, height, radius);
  boxBlurV(tmp, dst, width, height, radius);
}

export function guidedFilterAlpha(
  rgb: Uint8Array,
  alpha: Float32Array,
  trimap: Uint8Array,
  roiX: number,
  roiY: number,
  roiWidth: number,
  roiHeight: number,
  sourceWidth: number,
  hairDetail: number,
): Float32Array {
  const len = roiWidth * roiHeight;
  if (len === 0 || hairDetail <= 0) return new Float32Array(alpha);
  const radius = Math.max(2, Math.min(8, Math.round(2 + hairDetail * 4)));
  const eps = 0.002;
  const guide = new Float32Array(len);
  const guideSq = new Float32Array(len);
  const guideAlpha = new Float32Array(len);
  const tmp = new Float32Array(len);
  const meanI = new Float32Array(len);
  const meanP = new Float32Array(len);
  const meanII = new Float32Array(len);
  const meanIP = new Float32Array(len);

  for (let ry = 0; ry < roiHeight; ry += 1) {
    const srcRow = (roiY + ry) * sourceWidth + roiX;
    const dstRow = ry * roiWidth;
    for (let rx = 0; rx < roiWidth; rx += 1) {
      const p = (srcRow + rx) * 3;
      const g = (0.299 * rgb[p]! + 0.587 * rgb[p + 1]! + 0.114 * rgb[p + 2]!) / 255;
      const idx = dstRow + rx;
      const a = alpha[idx]!;
      guide[idx] = g;
      guideSq[idx] = g * g;
      guideAlpha[idx] = g * a;
    }
  }

  boxMean(guide, roiWidth, roiHeight, radius, tmp, meanI);
  boxMean(alpha, roiWidth, roiHeight, radius, tmp, meanP);
  boxMean(guideSq, roiWidth, roiHeight, radius, tmp, meanII);
  boxMean(guideAlpha, roiWidth, roiHeight, radius, tmp, meanIP);

  const coeffA = new Float32Array(len);
  const coeffB = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const varI = Math.max(0, meanII[i]! - meanI[i]! * meanI[i]!);
    const covIP = meanIP[i]! - meanI[i]! * meanP[i]!;
    const a = covIP / (varI + eps);
    coeffA[i] = a;
    coeffB[i] = meanP[i]! - a * meanI[i]!;
  }

  const meanA = new Float32Array(len);
  const meanB = new Float32Array(len);
  boxMean(coeffA, roiWidth, roiHeight, radius, tmp, meanA);
  boxMean(coeffB, roiWidth, roiHeight, radius, tmp, meanB);

  const out = new Float32Array(alpha);
  const blendWeight = Math.max(0.25, Math.min(0.95, 0.45 + hairDetail * 0.5));
  for (let i = 0; i < len; i += 1) {
    if (trimap[i] !== 128) continue;
    const q = Math.max(0, Math.min(1, meanA[i]! * guide[i]! + meanB[i]!));
    out[i] = alpha[i]! * (1 - blendWeight) + q * blendWeight;
  }
  return out;
}
