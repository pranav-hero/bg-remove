function boxBlurH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const k = r * 2 + 1;
  const inv = 1 / k;
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    let sum = 0;
    for (let dx = -r; dx <= r; dx += 1) {
      const cx = dx < 0 ? 0 : dx >= w ? w - 1 : dx;
      sum += src[row + cx]!;
    }
    dst[row] = sum * inv;
    for (let x = 1; x < w; x += 1) {
      const addX = x + r < w ? x + r : w - 1;
      const subX = x - r - 1 >= 0 ? x - r - 1 : 0;
      sum += src[row + addX]! - src[row + subX]!;
      dst[row + x] = sum * inv;
    }
  }
}

function boxBlurV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const k = r * 2 + 1;
  const inv = 1 / k;
  for (let x = 0; x < w; x += 1) {
    let sum = 0;
    for (let dy = -r; dy <= r; dy += 1) {
      const cy = dy < 0 ? 0 : dy >= h ? h - 1 : dy;
      sum += src[cy * w + x]!;
    }
    dst[x] = sum * inv;
    for (let y = 1; y < h; y += 1) {
      const addY = y + r < h ? y + r : h - 1;
      const subY = y - r - 1 >= 0 ? y - r - 1 : 0;
      sum += src[addY * w + x]! - src[subY * w + x]!;
      dst[y * w + x] = sum * inv;
    }
  }
}

function boxMean(src: Float32Array, width: number, height: number, radius: number, tmp: Float32Array, dst: Float32Array): void {
  boxBlurH(src, tmp, width, height, radius);
  boxBlurV(tmp, dst, width, height, radius);
}

let gfSlab = new Float32Array(0);

function getPlanes(len: number): Float32Array[] {
  const count = 26;
  const total = len * count;
  if (gfSlab.length < total) gfSlab = new Float32Array(total);
  const out: Float32Array[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(gfSlab.subarray(i * len, (i + 1) * len));
  }
  return out;
}

function boxMul(a: Float32Array, b: Float32Array, prod: Float32Array, tmp: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const len = w * h;
  for (let i = 0; i < len; i += 1) prod[i] = a[i]! * b[i]!;
  boxMean(prod, w, h, r, tmp, dst);
}

function solveLinearCoeffs(
  r: Float32Array,
  g: Float32Array,
  b: Float32Array,
  alphaSrc: Float32Array,
  w: number,
  h: number,
  radius: number,
): { meanAR: Float32Array; meanAG: Float32Array; meanAB: Float32Array; meanBias: Float32Array } {
  const len = w * h;
  const eps = 0.0015;
  const p = getPlanes(len);
  const prod = p[3]!;
  const tmp = p[4]!;
  const meanR = p[5]!;
  const meanG = p[6]!;
  const meanB = p[7]!;
  const meanP = p[8]!;
  const meanRR = p[9]!;
  const meanRG = p[10]!;
  const meanRB = p[11]!;
  const meanGG = p[12]!;
  const meanGB = p[13]!;
  const meanBB = p[14]!;
  const meanRP = p[15]!;
  const meanGP = p[16]!;
  const meanBP = p[17]!;
  const coeffR = p[18]!;
  const coeffG = p[19]!;
  const coeffB = p[20]!;
  const coeffBias = p[21]!;
  const meanAR = p[22]!;
  const meanAG = p[23]!;
  const meanAB = p[24]!;
  const meanBias = p[25]!;

  boxMean(r, w, h, radius, tmp, meanR);
  boxMean(g, w, h, radius, tmp, meanG);
  boxMean(b, w, h, radius, tmp, meanB);
  boxMean(alphaSrc, w, h, radius, tmp, meanP);

  boxMul(r, r, prod, tmp, meanRR, w, h, radius);
  boxMul(r, g, prod, tmp, meanRG, w, h, radius);
  boxMul(r, b, prod, tmp, meanRB, w, h, radius);
  boxMul(g, g, prod, tmp, meanGG, w, h, radius);
  boxMul(g, b, prod, tmp, meanGB, w, h, radius);
  boxMul(b, b, prod, tmp, meanBB, w, h, radius);
  boxMul(r, alphaSrc, prod, tmp, meanRP, w, h, radius);
  boxMul(g, alphaSrc, prod, tmp, meanGP, w, h, radius);
  boxMul(b, alphaSrc, prod, tmp, meanBP, w, h, radius);

  for (let i = 0; i < len; i += 1) {
    const mr = meanR[i]!;
    const mg = meanG[i]!;
    const mb = meanB[i]!;
    const mp = meanP[i]!;
    const srr = Math.max(0, meanRR[i]! - mr * mr) + eps;
    const srg = meanRG[i]! - mr * mg;
    const srb = meanRB[i]! - mr * mb;
    const sgg = Math.max(0, meanGG[i]! - mg * mg) + eps;
    const sgb = meanGB[i]! - mg * mb;
    const sbb = Math.max(0, meanBB[i]! - mb * mb) + eps;

    const c00 = sgg * sbb - sgb * sgb;
    const c01 = srb * sgb - srg * sbb;
    const c02 = srg * sgb - srb * sgg;
    const c11 = srr * sbb - srb * srb;
    const c12 = srg * srb - srr * sgb;
    const c22 = srr * sgg - srg * srg;
    const det = srr * c00 + srg * c01 + srb * c02;

    const covRP = meanRP[i]! - mr * mp;
    const covGP = meanGP[i]! - mg * mp;
    const covBP = meanBP[i]! - mb * mp;

    let ar = 0;
    let ag = 0;
    let ab = 0;
    if (det > 1e-12) {
      const invDet = 1 / det;
      ar = (c00 * covRP + c01 * covGP + c02 * covBP) * invDet;
      ag = (c01 * covRP + c11 * covGP + c12 * covBP) * invDet;
      ab = (c02 * covRP + c12 * covGP + c22 * covBP) * invDet;
    }
    coeffR[i] = ar;
    coeffG[i] = ag;
    coeffB[i] = ab;
    coeffBias[i] = mp - (ar * mr + ag * mg + ab * mb);
  }

  boxMean(coeffR, w, h, radius, tmp, meanAR);
  boxMean(coeffG, w, h, radius, tmp, meanAG);
  boxMean(coeffB, w, h, radius, tmp, meanAB);
  boxMean(coeffBias, w, h, radius, tmp, meanBias);
  return { meanAR, meanAG, meanAB, meanBias };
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
  const maxSide = Math.max(roiWidth, roiHeight);
  const out = new Float32Array(alpha);
  const blendWeight = Math.max(0.25, Math.min(0.95, 0.45 + hairDetail * 0.5));
  const inv255 = 1 / 255;

  if (maxSide <= 512) {
    const p = getPlanes(len);
    const r = p[0]!;
    const g = p[1]!;
    const b = p[2]!;
    for (let ry = 0; ry < roiHeight; ry += 1) {
      const srcRow = (roiY + ry) * sourceWidth + roiX;
      const dstRow = ry * roiWidth;
      for (let rx = 0; rx < roiWidth; rx += 1) {
        const sp = (srcRow + rx) * 3;
        const idx = dstRow + rx;
        r[idx] = (rgb[sp] ?? 0) * inv255;
        g[idx] = (rgb[sp + 1] ?? 0) * inv255;
        b[idx] = (rgb[sp + 2] ?? 0) * inv255;
      }
    }
    const { meanAR, meanAG, meanAB, meanBias } = solveLinearCoeffs(r, g, b, alpha, roiWidth, roiHeight, radius);
    for (let i = 0; i < len; i += 1) {
      if (trimap[i] !== 128) continue;
      const raw = meanAR[i]! * r[i]! + meanAG[i]! * g[i]! + meanAB[i]! * b[i]! + meanBias[i]!;
      const q = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
      out[i] = alpha[i]! * (1 - blendWeight) + q * blendWeight;
    }
    return out;
  }

  const scale = 512 / maxSide;
  const sw = Math.max(8, Math.round(roiWidth * scale));
  const sh = Math.max(8, Math.round(roiHeight * scale));
  const sLen = sw * sh;
  const p = getPlanes(sLen);
  const sr = p[0]!;
  const sg = p[1]!;
  const sb = p[2]!;
  const sAlpha = new Float32Array(sLen);
  const stepX = roiWidth / sw;
  const stepY = roiHeight / sh;

  for (let sy = 0; sy < sh; sy += 1) {
    const ry = Math.min(roiHeight - 1, Math.floor((sy + 0.5) * stepY));
    const srcRow = (roiY + ry) * sourceWidth + roiX;
    const alphaRow = ry * roiWidth;
    const dstRow = sy * sw;
    for (let sx = 0; sx < sw; sx += 1) {
      const rx = Math.min(roiWidth - 1, Math.floor((sx + 0.5) * stepX));
      const sp = (srcRow + rx) * 3;
      const di = dstRow + sx;
      sr[di] = (rgb[sp] ?? 0) * inv255;
      sg[di] = (rgb[sp + 1] ?? 0) * inv255;
      sb[di] = (rgb[sp + 2] ?? 0) * inv255;
      sAlpha[di] = alpha[alphaRow + rx]!;
    }
  }

  const subRadius = Math.max(2, Math.round(radius * scale));
  const { meanAR, meanAG, meanAB, meanBias } = solveLinearCoeffs(sr, sg, sb, sAlpha, sw, sh, subRadius);

  const scaleX = sw / roiWidth;
  const scaleY = sh / roiHeight;
  for (let ry = 0; ry < roiHeight; ry += 1) {
    const fyPos = (ry + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fyPos)));
    const y1 = Math.max(0, Math.min(sh - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, fyPos - y0));
    const sRow0 = y0 * sw;
    const sRow1 = y1 * sw;
    const dstRow = ry * roiWidth;
    const srcRow = (roiY + ry) * sourceWidth + roiX;
    for (let rx = 0; rx < roiWidth; rx += 1) {
      const i = dstRow + rx;
      if (trimap[i] !== 128) continue;
      const fxPos = (rx + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fxPos)));
      const x1 = Math.max(0, Math.min(sw - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, fxPos - x0));
      const i00 = sRow0 + x0;
      const i10 = sRow0 + x1;
      const i01 = sRow1 + x0;
      const i11 = sRow1 + x1;
      const ar = (meanAR[i00]! + (meanAR[i10]! - meanAR[i00]!) * fx) * (1 - fy) + (meanAR[i01]! + (meanAR[i11]! - meanAR[i01]!) * fx) * fy;
      const ag = (meanAG[i00]! + (meanAG[i10]! - meanAG[i00]!) * fx) * (1 - fy) + (meanAG[i01]! + (meanAG[i11]! - meanAG[i01]!) * fx) * fy;
      const ab = (meanAB[i00]! + (meanAB[i10]! - meanAB[i00]!) * fx) * (1 - fy) + (meanAB[i01]! + (meanAB[i11]! - meanAB[i01]!) * fx) * fy;
      const bias = (meanBias[i00]! + (meanBias[i10]! - meanBias[i00]!) * fx) * (1 - fy) + (meanBias[i01]! + (meanBias[i11]! - meanBias[i01]!) * fx) * fy;
      const sp = (srcRow + rx) * 3;
      const raw = ar * ((rgb[sp] ?? 0) * inv255) + ag * ((rgb[sp + 1] ?? 0) * inv255) + ab * ((rgb[sp + 2] ?? 0) * inv255) + bias;
      const q = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
      out[i] = alpha[i]! * (1 - blendWeight) + q * blendWeight;
    }
  }
  return out;
}
