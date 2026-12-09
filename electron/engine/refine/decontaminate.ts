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
  options?: { strength?: number; bitDepth?: number; radius?: number; zeroFarBackground?: boolean },
): Uint8Array | Uint16Array {
  const strength = Math.max(0, Math.min(1, options?.strength ?? 0.6));
  const zeroFar = Boolean(options?.zeroFarBackground);
  const isWide = rgb instanceof Uint16Array;
  const maxVal = isWide ? 65535 : 255;
  const out = isWide ? new Uint16Array(rgb) : new Uint8Array(rgb);
  if (width <= 0 || height <= 0) return out;
  if (strength <= 0 && !zeroFar) return out;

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
  if (maxX < minX || maxY < minY) {
    if (zeroFar) {
      for (let i = 0; i < width * height; i += 1) {
        if (alpha[i]! <= 0.001) {
          const p = i * 3;
          out[p] = 0;
          out[p + 1] = 0;
          out[p + 2] = 0;
        }
      }
    }
    return out;
  }

  const rx0 = Math.max(0, minX - radius * 2);
  const ry0 = Math.max(0, minY - radius * 2);
  const rx1 = Math.min(width - 1, maxX + radius * 2);
  const ry1 = Math.min(height - 1, maxY + radius * 2);
  if (zeroFar) {
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        if (x >= rx0 && x <= rx1 && y >= ry0 && y <= ry1) continue;
        if (alpha[row + x]! <= 0.001) {
          const p = (row + x) * 3;
          out[p] = 0;
          out[p + 1] = 0;
          out[p + 2] = 0;
        }
      }
    }
  }
  if (strength <= 0) {
    for (let y = ry0; y <= ry1; y += 1) {
      const row = y * width;
      for (let x = rx0; x <= rx1; x += 1) {
        if (alpha[row + x]! <= 0.001) {
          const p = (row + x) * 3;
          out[p] = 0;
          out[p + 1] = 0;
          out[p + 2] = 0;
        }
      }
    }
    return out;
  }
  const rw = rx1 - rx0 + 1;
  const rh = ry1 - ry0 + 1;
  const maxSide = Math.max(rw, rh);

  if (maxSide <= 512) {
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
        if (denom <= 1e-4) {
          if (zeroFar && a <= 0.001) {
            const p = si * 3;
            out[p] = 0;
            out[p + 1] = 0;
            out[p + 2] = 0;
          }
          continue;
        }
        const estR = bR[di]! / denom;
        const estG = bG[di]! / denom;
        const estB = bB[di]! / denom;
        const p = si * 3;
        const blend = a <= 0.001 ? 1 : strength * Math.min(1, (1 - a) * 1.6);
        out[p] = Math.max(0, Math.min(maxVal, Math.round(rgb[p]! + (estR - rgb[p]!) * blend)));
        out[p + 1] = Math.max(0, Math.min(maxVal, Math.round(rgb[p + 1]! + (estG - rgb[p + 1]!) * blend)));
        out[p + 2] = Math.max(0, Math.min(maxVal, Math.round(rgb[p + 2]! + (estB - rgb[p + 2]!) * blend)));
      }
    }
    return out;
  }

  const scale = 384 / maxSide;
  const sw = Math.max(8, Math.round(rw * scale));
  const sh = Math.max(8, Math.round(rh * scale));
  const sLen = sw * sh;
  const { wAlpha, wR, wG, wB, tmp, bAlpha, bR, bG, bB, colSum } = getScratch(sLen, sw);
  const stepX = rw / sw;
  const stepY = rh / sh;

  for (let sy = 0; sy < sh; sy += 1) {
    const srcY = ry0 + Math.min(rh - 1, Math.floor((sy + 0.5) * stepY));
    const srcRow = srcY * width + rx0;
    const dstRow = sy * sw;
    for (let sx = 0; sx < sw; sx += 1) {
      const si = srcRow + Math.min(rw - 1, Math.floor((sx + 0.5) * stepX));
      const di = dstRow + sx;
      const a = alpha[si]!;
      const coreWeight = a >= 0.85 ? a : a * a * 0.25;
      wAlpha[di] = coreWeight;
      const p = si * 3;
      wR[di] = rgb[p]! * coreWeight;
      wG[di] = rgb[p + 1]! * coreWeight;
      wB[di] = rgb[p + 2]! * coreWeight;
    }
  }

  const subRadius = Math.max(1, Math.round(radius * scale));
  blurChannel(wAlpha, tmp, bAlpha, colSum, sw, sh, subRadius);
  blurChannel(wR, tmp, bR, colSum, sw, sh, subRadius);
  blurChannel(wG, tmp, bG, colSum, sw, sh, subRadius);
  blurChannel(wB, tmp, bB, colSum, sw, sh, subRadius);

  const scaleX = sw / rw;
  const scaleY = sh / rh;
  for (let y = 0; y < rh; y += 1) {
    const fyPos = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fyPos)));
    const y1 = Math.max(0, Math.min(sh - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, fyPos - y0));
    const sRow0 = y0 * sw;
    const sRow1 = y1 * sw;
    const srcRow = (ry0 + y) * width + rx0;
    for (let x = 0; x < rw; x += 1) {
      const si = srcRow + x;
      const a = alpha[si]!;
      if (a >= 0.999) continue;
      const fxPos = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fxPos)));
      const x1 = Math.max(0, Math.min(sw - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, fxPos - x0));
      const i00 = sRow0 + x0;
      const i10 = sRow0 + x1;
      const i01 = sRow1 + x0;
      const i11 = sRow1 + x1;
      const denom = (bAlpha[i00]! + (bAlpha[i10]! - bAlpha[i00]!) * fx) * (1 - fy) + (bAlpha[i01]! + (bAlpha[i11]! - bAlpha[i01]!) * fx) * fy;
      if (denom <= 1e-4) {
        if (zeroFar && a <= 0.001) {
          const p = si * 3;
          out[p] = 0;
          out[p + 1] = 0;
          out[p + 2] = 0;
        }
        continue;
      }
      const estR = ((bR[i00]! + (bR[i10]! - bR[i00]!) * fx) * (1 - fy) + (bR[i01]! + (bR[i11]! - bR[i01]!) * fx) * fy) / denom;
      const estG = ((bG[i00]! + (bG[i10]! - bG[i00]!) * fx) * (1 - fy) + (bG[i01]! + (bG[i11]! - bG[i01]!) * fx) * fy) / denom;
      const estB = ((bB[i00]! + (bB[i10]! - bB[i00]!) * fx) * (1 - fy) + (bB[i01]! + (bB[i11]! - bB[i01]!) * fx) * fy) / denom;
      const p = si * 3;
      const blend = a <= 0.001 ? 1 : strength * Math.min(1, (1 - a) * 1.6);
      out[p] = Math.max(0, Math.min(maxVal, Math.round(rgb[p]! + (estR - rgb[p]!) * blend)));
      out[p + 1] = Math.max(0, Math.min(maxVal, Math.round(rgb[p + 1]! + (estG - rgb[p + 1]!) * blend)));
      out[p + 2] = Math.max(0, Math.min(maxVal, Math.round(rgb[p + 2]! + (estB - rgb[p + 2]!) * blend)));
    }
  }

  return out;
}
