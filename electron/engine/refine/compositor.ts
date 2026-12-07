import { parseHexRgb } from "../../../shared/background";

export function makeSolidBackgroundRgb(
  hex: string,
  width: number,
  height: number,
  bitDepth = 8,
): Uint8Array | Uint16Array {
  const [r8, g8, b8] = parseHexRgb(hex);
  const len = width * height;
  if (bitDepth > 8) {
    const r = r8 * 257;
    const g = g8 * 257;
    const b = b8 * 257;
    const out = new Uint16Array(len * 3);
    for (let i = 0; i < len * 3; i += 3) {
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
    }
    return out;
  }
  const out = new Uint8Array(len * 3);
  for (let i = 0; i < len * 3; i += 3) {
    out[i] = r8;
    out[i + 1] = g8;
    out[i + 2] = b8;
  }
  return out;
}

export function compositeStraightAlpha(
  fgRgb: Uint8Array | Uint16Array,
  alpha: Float32Array,
  bgRgb: Uint8Array | Uint16Array,
  width: number,
  height: number,
  bitDepth = 8,
): Uint8Array | Uint16Array {
  const len = width * height;
  const isWide = fgRgb instanceof Uint16Array || bitDepth > 8;
  const out = isWide ? new Uint16Array(len * 3) : new Uint8Array(len * 3);
  const maxVal = isWide ? 65535 : 255;

  for (let i = 0; i < len; i += 1) {
    const a = alpha[i]!;
    const p = i * 3;
    if (a >= 0.9999) {
      out[p] = fgRgb[p]!;
      out[p + 1] = fgRgb[p + 1]!;
      out[p + 2] = fgRgb[p + 2]!;
    } else if (a <= 0.0001) {
      out[p] = bgRgb[p]!;
      out[p + 1] = bgRgb[p + 1]!;
      out[p + 2] = bgRgb[p + 2]!;
    } else {
      const inv = 1 - a;
      out[p] = Math.max(0, Math.min(maxVal, Math.round(fgRgb[p]! * a + bgRgb[p]! * inv)));
      out[p + 1] = Math.max(0, Math.min(maxVal, Math.round(fgRgb[p + 1]! * a + bgRgb[p + 1]! * inv)));
      out[p + 2] = Math.max(0, Math.min(maxVal, Math.round(fgRgb[p + 2]! * a + bgRgb[p + 2]! * inv)));
    }
  }
  return out;
}

export function packStraightRgbaBuffer(
  fgRgb: Uint8Array | Uint16Array,
  alpha: Float32Array,
  width: number,
  height: number,
  bitDepth = 8,
  reuseBuf?: Buffer,
): Buffer {
  const len = width * height;
  const srcWide = fgRgb instanceof Uint16Array;
  if (bitDepth > 8) {
    const need = len * 8;
    const buf = reuseBuf && reuseBuf.byteLength >= need ? reuseBuf : Buffer.allocUnsafe(need);
    if (srcWide) {
      for (let i = 0; i < len; i += 1) {
        const p = i * 3;
        const q = i * 8;
        const a16 = Math.max(0, Math.min(65535, Math.round(alpha[i]! * 65535)));
        buf.writeUInt16LE(Math.min(65535, fgRgb[p]!), q);
        buf.writeUInt16LE(Math.min(65535, fgRgb[p + 1]!), q + 2);
        buf.writeUInt16LE(Math.min(65535, fgRgb[p + 2]!), q + 4);
        buf.writeUInt16LE(a16, q + 6);
      }
    } else {
      for (let i = 0; i < len; i += 1) {
        const p = i * 3;
        const q = i * 8;
        const a16 = Math.max(0, Math.min(65535, Math.round(alpha[i]! * 65535)));
        buf.writeUInt16LE(fgRgb[p]! * 257, q);
        buf.writeUInt16LE(fgRgb[p + 1]! * 257, q + 2);
        buf.writeUInt16LE(fgRgb[p + 2]! * 257, q + 4);
        buf.writeUInt16LE(a16, q + 6);
      }
    }
    return buf.subarray(0, need);
  }
  const need = len * 4;
  const buf = reuseBuf && reuseBuf.byteLength >= need ? reuseBuf : Buffer.allocUnsafe(need);
  if (srcWide) {
    for (let i = 0; i < len; i += 1) {
      const p = i * 3;
      const q = i * 4;
      buf[q] = Math.min(255, fgRgb[p]! >> 8);
      buf[q + 1] = Math.min(255, fgRgb[p + 1]! >> 8);
      buf[q + 2] = Math.min(255, fgRgb[p + 2]! >> 8);
      buf[q + 3] = Math.max(0, Math.min(255, Math.round(alpha[i]! * 255)));
    }
  } else {
    for (let i = 0; i < len; i += 1) {
      const p = i * 3;
      const q = i * 4;
      buf[q] = fgRgb[p]!;
      buf[q + 1] = fgRgb[p + 1]!;
      buf[q + 2] = fgRgb[p + 2]!;
      buf[q + 3] = Math.max(0, Math.min(255, Math.round(alpha[i]! * 255)));
    }
  }
  return buf.subarray(0, need);
}

