function blurFloatH(src: Float32Array, dst: Float32Array, width: number, height: number, r: number): void {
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

interface DecontamScratch {
  cap: number;
  wAlpha: Float32Array;
  wR: Float32Array;
  wG: Float32Array;
  wB: Float32Array;
  tmp: Float32Array;
  bAlpha: Float32Array;
  bR: Float32Array;
  bG: Float32Array;
  bB: Float32Array;
  colSum: Float32Array;
}

let scratch: DecontamScratch | null = null;

function getScratch(len: number, width: number): DecontamScratch {
  if (!scratch || scratch.cap < len) {
    scratch = {
      cap: len,
      wAlpha: new Float32Array(len),
      wR: new Float32Array(len),
      wG: new Float32Array(len),
      wB: new Float32Array(len),
      tmp: new Float32Array(len),
      bAlpha: new Float32Array(len),
      bR: new Float32Array(len),
      bG: new Float32Array(len),
      bB: new Float32Array(len),
      colSum: new Float32Array(width),
    };
  } else if (scratch.colSum.length < width) {
    scratch.colSum = new Float32Array(width);
  }
  return scratch;
}

function blurFloatV(src: Float32Array, dst: Float32Array, colSum: Float32Array, width: number, height: number, r: number): void {
  const inv = 1 / (r * 2 + 1);
  colSum.fill(0, 0, width);
  for (let ky = -r; ky <= r; ky += 1) {
    const cy = ky < 0 ? 0 : ky >= height ? height - 1 : ky;
    const row = cy * width;
    for (let x = 0; x < width; x += 1) {
      colSum[x]! += src[row + x]!;
    }
  }
  for (let y = 0; y < height; y += 1) {
    const dstRow = y * width;
    const addRow = (y + r + 1 < height ? y + r + 1 : height - 1) * width;
    const subRow = (y - r >= 0 ? y - r : 0) * width;
    for (let x = 0; x < width; x += 1) {
      dst[dstRow + x] = colSum[x]! * inv;
      colSum[x]! += src[addRow + x]! - src[subRow + x]!;
    }
  }
}

function blurChannel(
  src: Float32Array,
  tmp: Float32Array,
  dst: Float32Array,
  colSum: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  blurFloatH(src, tmp, width, height, radius);
  blurFloatV(tmp, dst, colSum, width, height, radius);
}

export function decontaminateRoi(
  rgb: Uint8Array | Uint16Array,
  alpha: Float32Array,
  width: number,
  height: number,
  options?: { strength?: number; bitDepth?: number; radius?: number },
): Uint8Array | Uint16Array {
  const strength = Math.max(0, Math.min(1, options?.strength ?? 0.6));
  const isWide = rgb instanceof Uint16Array;
  const maxVal = isWide ? 65535 : 255;
  const out = isWide ? new Uint16Array(rgb) : new Uint8Array(rgb);
  if (strength <= 0 || width <= 0 || height <= 0) return out;

  const radius = Math.max(2, options?.radius ?? Math.round(Math.max(4, Math.min(24, height * 0.03))));
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const a = alpha[row + x]!;
      if (a > 0.001 && a < 0.999) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return out;

  const rx0 = Math.max(0, minX - radius * 2);
  const ry0 = Math.max(0, minY - radius * 2);
  const rx1 = Math.min(width - 1, maxX + radius * 2);
  const ry1 = Math.min(height - 1, maxY + radius * 2);
  const rw = rx1 - rx0 + 1;
  const rh = ry1 - ry0 + 1;
  const len = rw * rh;

  const { wAlpha, wR, wG, wB, tmp, bAlpha, bR, bG, bB, colSum } = getScratch(len, rw);

  for (let y = 0; y < rh; y += 1) {
    const srcRow = (ry0 + y) * width + rx0;
    const dstRow = y * rw;
    for (let x = 0; x < rw; x += 1) {
      const si = srcRow + x;
      const di = dstRow + x;
      const a = alpha[si]!;
      const coreWeight = a >= 0.85 ? a : a * a * 0.25;
      wAlpha[di] = coreWeight;
      const p = si * 3;
      wR[di] = rgb[p]! * coreWeight;
      wG[di] = rgb[p + 1]! * coreWeight;
      wB[di] = rgb[p + 2]! * coreWeight;
    }
  }

  blurChannel(wAlpha, tmp, bAlpha, colSum, rw, rh, radius);
  blurChannel(wR, tmp, bR, colSum, rw, rh, radius);
  blurChannel(wG, tmp, bG, colSum, rw, rh, radius);
  blurChannel(wB, tmp, bB, colSum, rw, rh, radius);

  for (let y = 0; y < rh; y += 1) {
    const srcRow = (ry0 + y) * width + rx0;
    const dstRow = y * rw;
    for (let x = 0; x < rw; x += 1) {
      const si = srcRow + x;
      const di = dstRow + x;
      const a = alpha[si]!;
      if (a >= 0.999) continue;
      const denom = bAlpha[di]!;
      if (denom <= 1e-4) continue;
      const estR = bR[di]! / denom;
      const estG = bG[di]! / denom;
      const estB = bB[di]! / denom;
      const p = si * 3;
      const blend = a <= 0.001 ? 1 : strength;
      out[p] = Math.max(0, Math.min(maxVal, Math.round(rgb[p]! + (estR - rgb[p]!) * blend)));
      out[p + 1] = Math.max(0, Math.min(maxVal, Math.round(rgb[p + 1]! + (estG - rgb[p + 1]!) * blend)));
      out[p + 2] = Math.max(0, Math.min(maxVal, Math.round(rgb[p + 2]! + (estB - rgb[p + 2]!) * blend)));
    }
  }

  return out;
}
