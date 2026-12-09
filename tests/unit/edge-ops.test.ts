import { describe, expect, it } from "vitest";
import { DEFAULT_EDGE_PARAMS } from "../../shared/refine-params";
import { applyEdgeOps, guidedFilterAlpha } from "../../electron/engine/refine/edge-ops";

function makeCenteredSquare(w: number, h: number, size: number): Float32Array {
  const buf = new Float32Array(w * h);
  const x0 = Math.floor((w - size) / 2);
  const y0 = Math.floor((h - size) / 2);
  for (let y = y0; y < y0 + size; y += 1) {
    for (let x = x0; x < x0 + size; x += 1) {
      buf[y * w + x] = 1;
    }
  }
  return buf;
}

describe("edge controls", () => {
  it("is identity at default params, symmetric, monotonic on shrink/grow, and clip-idempotent", () => {
    const w = 128;
    const h = 128;
    const src = makeCenteredSquare(w, h, 48);

    const identity = applyEdgeOps(src, w, h, 2160, DEFAULT_EDGE_PARAMS);
    expect(Buffer.from(identity.buffer).equals(Buffer.from(src.buffer))).toBe(true);

    const grown = applyEdgeOps(src, w, h, 2160, { ...DEFAULT_EDGE_PARAMS, shrinkGrowPx: 4 });
    const shrunk = applyEdgeOps(src, w, h, 2160, { ...DEFAULT_EDGE_PARAMS, shrinkGrowPx: -4 });
    const sum = (arr: Float32Array) => arr.reduce((a, b) => a + b, 0);
    expect(sum(grown)).toBeGreaterThan(sum(src));
    expect(sum(shrunk)).toBeLessThan(sum(src));

    const feathered = applyEdgeOps(src, w, h, 2160, { ...DEFAULT_EDGE_PARAMS, featherPx: 4 });
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w / 2; x += 1) {
        const left = feathered[y * w + x]!;
        const right = feathered[y * w + (w - 1 - x)]!;
        expect(Math.abs(left - right)).toBeLessThan(1e-5);
      }
    }

    const clipped1 = applyEdgeOps(feathered, w, h, 2160, { ...DEFAULT_EDGE_PARAMS, clipBlack: 0.2, clipWhite: 0.8 });
    const clipped2 = applyEdgeOps(clipped1, w, h, 2160, { ...DEFAULT_EDGE_PARAMS, clipBlack: 0.2, clipWhite: 0.8 });
    for (let i = 0; i < clipped1.length; i += 1) {
      if (clipped1[i] === 0) expect(clipped2[i]).toBe(0);
      if (clipped1[i] === 1) expect(clipped2[i]).toBe(1);
    }
  });

  it("meets <= 150 ms budget on 1080p ROI and matches preview/render identically", () => {
    const w = 640;
    const h = 480;
    const src = makeCenteredSquare(w, h, 240);
    const params = { shrinkGrowPx: 2, featherPx: 4, softness: 0.2, clipBlack: 0.1, clipWhite: 0.9, smoothPx: 2 };
    applyEdgeOps(src, w, h, 1080, params);
    const t0 = performance.now();
    const preview = applyEdgeOps(src, w, h, 1080, params);
    const elapsed = performance.now() - t0;
    console.log("EDGE_1080P_ROI_MS", elapsed.toFixed(2));
    expect(elapsed).toBeLessThanOrEqual(150);

    const render = applyEdgeOps(src, w, h, 1080, params);
    expect(Buffer.from(preview.buffer).equals(Buffer.from(render.buffer))).toBe(true);
  });

  it("separates iso-luminant red foreground from green background via RGB guided filter", () => {
    const w = 64;
    const h = 64;
    const rgb = new Uint8Array(w * h * 3);
    const alpha = new Float32Array(w * h);
    const trimap = new Uint8Array(w * h).fill(128);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        const p = i * 3;
        const isFgSide = x < 32;
        if (isFgSide) {
          rgb[p] = 180;
          rgb[p + 1] = 0;
          rgb[p + 2] = 0;
        } else {
          rgb[p] = 0;
          rgb[p + 1] = 92;
          rgb[p + 2] = 0;
        }
        alpha[i] = x < 26 ? 1 : x >= 38 ? 0 : 0.5;
      }
    }
    const refined = guidedFilterAlpha(rgb, alpha, trimap, 0, 0, w, h, w, 0.8);
    expect(refined[32 * w + 28]!).toBeGreaterThan(refined[32 * w + 35]! + 0.15);
  });
});
