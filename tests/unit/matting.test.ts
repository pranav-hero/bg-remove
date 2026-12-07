import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_REFINE_SETTINGS } from "../../shared/refine-params";
import { InferenceManager } from "../../electron/engine/infer/manager";
import { upsampleMaskRoi } from "../../electron/engine/refine/geometry";
import { MattingService, mergeBandMatte } from "../../electron/engine/refine/matting";

function makeHairTestRoi(width: number, height: number) {
  const low = new Uint8Array(256 * 256);
  for (let y = 80; y < 176; y += 1) {
    for (let x = 80; x < 176; x += 1) {
      low[y * 256 + x] = 255;
    }
  }
  const maskRes = upsampleMaskRoi(low, 256, 256, width, height, { x: 0, y: 0, width, height }, { hairDetail: 0.5 });
  const matted = new Float32Array(maskRes.prob);
  for (let i = 0; i < matted.length; i += 1) {
    if (maskRes.trimap[i] === 128) matted[i] = 0.72;
    else if (maskRes.trimap[i] === 255) matted[i] = 0.99;
    else matted[i] = 0.02;
  }
  return { maskRes, matted };
}

describe("matting integration", () => {
  it("never changes pixels outside the uncertain band and merges hair alpha inside band", () => {
    const { maskRes, matted } = makeHairTestRoi(320, 240);
    const merged = mergeBandMatte(maskRes, matted);
    for (let i = 0; i < merged.length; i += 1) {
      if (maskRes.trimap[i] === 255) expect(merged[i]).toBe(1);
      else if (maskRes.trimap[i] === 0) expect(merged[i]).toBe(0);
      else expect(merged[i]).toBeCloseTo(0.72, 4);
    }
  });

  it("skips the model below best tier and handles matting failure fallback cleanly", async () => {
    const modelsRoot = join(process.cwd(), "resources", "models");
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const service = new MattingService(manager, modelsRoot, "balanced");
    const width = 320;
    const height = 240;
    const rgb = new Uint8Array(width * height * 3).fill(120);
    const { maskRes } = makeHairTestRoi(width, height);

    const fastRes = await service.refineRoi(rgb, width, height, maskRes, { ...DEFAULT_REFINE_SETTINGS, tier: "fast" });
    expect(fastRes.tierUsed).toBe("fast");
    console.log("MATTING_FAST_MS", fastRes.mattingMs.toFixed(2));

    const brokenService = new MattingService(manager, join(process.cwd(), "nonexistent-models"), "balanced");
    const fallbackRes = await brokenService.refineRoi(rgb, width, height, maskRes, { ...DEFAULT_REFINE_SETTINGS, tier: "best" });
    expect(fallbackRes.tierUsed).toBe("fast");
    expect(fallbackRes.warnings).toBe(1);
  });
});
