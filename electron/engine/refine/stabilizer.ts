export class TemporalStabilizer {
  private prevAlpha: Float32Array | null = null;
  private prevLuma: Float32Array | null = null;
  private currLuma: Float32Array | null = null;
  private prevFrame = -2;
  private prevWidth = 0;
  private prevHeight = 0;

  reset(): void {
    this.prevAlpha = null;
    this.prevLuma = null;
    this.currLuma = null;
    this.prevFrame = -2;
    this.prevWidth = 0;
    this.prevHeight = 0;
  }

  step(
    frame: number,
    alpha: Float32Array,
    trimap: Uint8Array,
    rgb: Uint8Array | Uint16Array,
    width: number,
    height: number,
    options?: { strength?: number; bitDepth?: number; isCut?: boolean },
  ): Float32Array {
    const strength = Math.max(0, Math.min(1, options?.strength ?? 0.6));
    const maxVal = rgb instanceof Uint16Array ? 65535 : 255;
    const len = width * height;
    if (!this.currLuma || this.currLuma.length !== len) {
      this.currLuma = new Float32Array(len);
    }
    const currLuma = this.currLuma;
    const invMax = 1 / maxVal;
    for (let i = 0; i < len; i += 1) {
      const p = i * 3;
      currLuma[i] = (0.299 * rgb[p]! + 0.587 * rgb[p + 1]! + 0.114 * rgb[p + 2]!) * invMax;
    }

    if (!this.prevAlpha || this.prevAlpha.length !== len) {
      this.prevAlpha = new Float32Array(len);
    }
    if (!this.prevLuma || this.prevLuma.length !== len) {
      this.prevLuma = new Float32Array(len);
    }

    if (
      options?.isCut ||
      frame !== this.prevFrame + 1 ||
      width !== this.prevWidth ||
      height !== this.prevHeight ||
      strength <= 0
    ) {
      const out = new Float32Array(alpha);
      this.prevAlpha.set(out);
      this.prevLuma.set(currLuma);
      this.prevFrame = frame;
      this.prevWidth = width;
      this.prevHeight = height;
      return out;
    }

    const out = new Float32Array(alpha);
    for (let i = 0; i < len; i += 1) {
      if (trimap[i] !== 128) continue;
      const curA = alpha[i]!;
      const oldA = this.prevAlpha[i]!;
      const lumaDiff = Math.abs(currLuma[i]! - this.prevLuma[i]!);
      const alphaDiff = Math.abs(curA - oldA);
      const w = strength * Math.exp(-lumaDiff * 18) * Math.exp(-alphaDiff * 2.5);
      out[i] = oldA * w + curA * (1 - w);
    }

    this.prevAlpha.set(out);
    this.prevLuma.set(currLuma);
    this.prevFrame = frame;
    return out;
  }
}
