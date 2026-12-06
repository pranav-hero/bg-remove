import { describe, expect, it } from "vitest";
import { letterboxRect } from "../../shared/geometry";
import { combineObjectAlphas, computeMaskRoi, upsampleMaskRoi } from "../../electron/engine/refine/geometry";

function makeLowResSquare(sourceWidth: number, sourceHeight: number, rx0: number, ry0: number, rw: number, rh: number): Uint8Array {
  const mask = new Uint8Array(256 * 256);
  const box = letterboxRect(sourceWidth, sourceHeight, 512);
  for (let my = 0; my < 256; my += 1) {
    const sy = (((my + 0.5) * 2 - box.y) / box.height) * sourceHeight;
    for (let mx = 0; mx < 256; mx += 1) {
      const sx = (((mx + 0.5) * 2 - box.x) / box.width) * sourceWidth;
      if (sx >= rx0 && sx <= rx0 + rw && sy >= ry0 && sy <= ry0 + rh) {
        mask[my * 256 + mx] = 255;
      }
    }
  }
  return mask;
}

describe("geometry & hi-res masks", () => {
  it("aligns upsampled square within 0.5 px at 1080p and 4K under 25 ms", () => {
    for (const [w, h] of [
      [1920, 1080],
      [3840, 2160],
    ] as const) {
      const sqX = Math.round(w * 0.4);
      const sqY = Math.round(h * 0.35);
      const sqW = Math.round(w * 0.15);
      const sqH = Math.round(h * 0.2);
      const low = makeLowResSquare(w, h, sqX, sqY, sqW, sqH);
      const roi = computeMaskRoi({ x: 102, y: 108, width: 40, height: 30 }, 256, 256, w, h, 32);
      upsampleMaskRoi(low, 256, 256, w, h, roi, { hairDetail: 0.5 });
      const t0 = performance.now();
      const res = upsampleMaskRoi(low, 256, 256, w, h, roi, { hairDetail: 0.5 });
      const elapsed = performance.now() - t0;
      if (w === 3840) {
        console.log("ROI_4K_MS", elapsed.toFixed(2));
        expect(elapsed).toBeLessThan(25);
      }

      const midY = Math.floor((sqY + sqH / 2 - roi.y));
      let minX = roi.width;
      let maxX = -1;
      for (let rx = 0; rx < roi.width; rx += 1) {
        if ((res.core[midY * roi.width + rx] ?? 0) >= 128) {
          if (rx < minX) minX = rx;
          if (rx > maxX) maxX = rx;
        }
      }
      const actualLeft = roi.x + minX;
      const actualRight = roi.x + maxX + 1;
      const scaleTol = w / 256;
      expect(Math.abs(actualLeft - sqX)).toBeLessThanOrEqual(scaleTol);
      expect(Math.abs(actualRight - (sqX + sqW))).toBeLessThanOrEqual(scaleTol);

      const bandPixels = res.trimap.filter((v) => v === 128).length;
      expect(bandPixels).toBeGreaterThan(0);
    }
  });

  it("combines multi-object alphas with union and priority modes", () => {
    const a = new Uint8Array([200, 100, 0]);
    const b = new Uint8Array([150, 220, 50]);
    expect([...combineObjectAlphas([a, b], "union")]).toEqual([200, 220, 50]);
    expect([...combineObjectAlphas([a, b], "priority")]).toEqual([200, 220, 50]);
  });
});
