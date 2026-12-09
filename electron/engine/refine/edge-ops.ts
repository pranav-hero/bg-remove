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

export { guidedFilterAlpha } from "./guided-filter";
