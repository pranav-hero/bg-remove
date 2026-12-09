import { describe, expect, it } from "vitest";
import { decontaminateRoi } from "../../electron/engine/refine/decontaminate";

describe("foreground decontamination", () => {
  it("drops green-spill halo >= 70% while keeping alpha=1 bit-exact and setting alpha=0 to fg", () => {
    const w = 96;
    const h = 96;
    const rgb = new Uint8Array(w * h * 3);
    const alpha = new Float32Array(w * h);

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        const p = i * 3;
        if (x < 40) {
          alpha[i] = 1;
          rgb[p] = 220;
          rgb[p + 1] = 40;
          rgb[p + 2] = 40;
        } else if (x < 48) {
          const a = 0.5;
          alpha[i] = a;
          rgb[p] = Math.round(220 * a + 0 * (1 - a));
          rgb[p + 1] = Math.round(40 * a + 255 * (1 - a));
          rgb[p + 2] = Math.round(40 * a + 0 * (1 - a));
        } else {
          alpha[i] = 0;
          rgb[p] = 0;
          rgb[p + 1] = 255;
          rgb[p + 2] = 0;
        }
      }
    }

    const t0 = performance.now();
    const clean = decontaminateRoi(rgb, alpha, w, h, { strength: 1.0, radius: 12 }) as Uint8Array;
    const ms = performance.now() - t0;
    console.log("DECONTAM_MS", ms.toFixed(2));

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < 40; x += 1) {
        const p = (y * w + x) * 3;
        expect(clean[p]).toBe(220);
        expect(clean[p + 1]).toBe(40);
        expect(clean[p + 2]).toBe(40);
      }
    }

    const midRow = 48 * w;
    const beforeSpill = rgb[(midRow + 44) * 3 + 1]! - 40;
    const afterSpill = clean[(midRow + 44) * 3 + 1]! - 40;
    const dropRatio = 1 - afterSpill / beforeSpill;
    expect(dropRatio).toBeGreaterThanOrEqual(0.7);

    const zeroPx = (midRow + 49) * 3;
    expect(clean[zeroPx]).toBeGreaterThan(150);
    expect(clean[zeroPx + 1]).toBeLessThan(100);
  });

  it("zeroes far-background RGB when zeroFarBackground is true while preserving boundary bleed and opaque fg", () => {
    const w = 128;
    const h = 128;
    const rgb = new Uint8Array(w * h * 3);
    const alpha = new Float32Array(w * h);

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        const p = i * 3;
        if (x < 24 && y < 64) {
          alpha[i] = 1;
          rgb[p] = 210;
          rgb[p + 1] = 60;
          rgb[p + 2] = 50;
        } else if (x >= 24 && x < 28 && y < 64) {
          alpha[i] = 0.5;
          rgb[p] = 105;
          rgb[p + 1] = 140;
          rgb[p + 2] = 120;
        } else {
          alpha[i] = 0;
          rgb[p] = 40;
          rgb[p + 1] = 180;
          rgb[p + 2] = 90;
        }
      }
    }

    const clean = decontaminateRoi(rgb, alpha, w, h, { strength: 1.0, radius: 6, zeroFarBackground: true }) as Uint8Array;
    const fgPx = (10 * w + 10) * 3;
    expect(clean[fgPx]).toBe(210);
    expect(clean[fgPx + 1]).toBe(60);
    expect(clean[fgPx + 2]).toBe(50);

    const farPx = (110 * w + 110) * 3;
    expect(clean[farPx]).toBe(0);
    expect(clean[farPx + 1]).toBe(0);
    expect(clean[farPx + 2]).toBe(0);

    const boundaryOutPx = (10 * w + 29) * 3;
    expect(clean[boundaryOutPx]).toBeGreaterThan(150);

    const cleanDisabled = decontaminateRoi(rgb, alpha, w, h, { strength: 0, radius: 6, zeroFarBackground: true }) as Uint8Array;
    expect(cleanDisabled[farPx]).toBe(0);
    expect(cleanDisabled[farPx + 1]).toBe(0);
    expect(cleanDisabled[farPx + 2]).toBe(0);
  });
});
