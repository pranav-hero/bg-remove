import { describe, expect, it } from "vitest";
import { TemporalStabilizer } from "../../electron/engine/refine/stabilizer";

describe("temporal stabilizer", () => {
  it("cuts static-hair flicker variance >= 50%, stays deterministic, and does not bleed across cuts", () => {
    const w = 32;
    const h = 32;
    const len = w * h;
    const trimap = new Uint8Array(len).fill(128);
    const rgbStatic = new Uint8Array(len * 3).fill(128);
    const rgbCut = new Uint8Array(len * 3).fill(240);

    const stabilizer = new TemporalStabilizer();
    const rawSamples: number[] = [];
    const stabSamples: number[] = [];

    for (let f = 0; f < 12; f += 1) {
      const val = f % 2 === 0 ? 0.35 : 0.75;
      const alpha = new Float32Array(len).fill(val);
      const out = stabilizer.step(f, alpha, trimap, rgbStatic, w, h, { strength: 0.8 });
      rawSamples.push(val);
      stabSamples.push(out[0]!);
    }

    const variance = (arr: number[]) => {
      const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
      return arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length;
    };
    expect(variance(stabSamples.slice(2))).toBeLessThanOrEqual(variance(rawSamples.slice(2)) * 0.5);

    const cutAlpha = new Float32Array(len).fill(0.1);
    const afterCut = stabilizer.step(12, cutAlpha, trimap, rgbCut, w, h, { strength: 0.8, isCut: true });
    expect(afterCut[0]).toBeCloseTo(0.1, 6);

    const stabA = new TemporalStabilizer();
    const stabB = new TemporalStabilizer();
    const a1 = stabA.step(0, new Float32Array(len).fill(0.4), trimap, rgbStatic, w, h, { strength: 0.6 });
    const a2 = stabA.step(1, new Float32Array(len).fill(0.7), trimap, rgbStatic, w, h, { strength: 0.6 });
    const b1 = stabB.step(0, new Float32Array(len).fill(0.4), trimap, rgbStatic, w, h, { strength: 0.6 });
    const b2 = stabB.step(1, new Float32Array(len).fill(0.7), trimap, rgbStatic, w, h, { strength: 0.6 });
    expect(a1[0]).toBe(b1[0]);
    expect(a2[0]).toBe(b2[0]);
  });
});
