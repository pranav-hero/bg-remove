import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { InferenceManager } from "../../electron/engine/infer/manager";
import { MaskCacheStore } from "../../electron/engine/masks/store";
import { MaskDecoderService } from "../../electron/engine/seg/decoder";
import { EmbeddingService } from "../../electron/engine/seg/embeddings";
import {
  computeAffectedRange,
  detectHardCuts,
  isObjectLost,
  trackBidirectional,
  trackMultiObject,
} from "../../electron/engine/track/advanced";
import { VideoTracker } from "../../electron/engine/track/tracker";

const dir = mkdtempSync(join(tmpdir(), "bgremover-adv-"));

function makeTwoObjectFrame(frame: number): Uint8Array {
  const size = 512;
  const rgb = new Uint8Array(size * size * 3).fill(25);
  const cx1 = 150 + frame * 10;
  const cx2 = 360 - frame * 10;
  for (let y = 200; y < 312; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const in1 = Math.abs(x - cx1) <= 45;
      const in2 = Math.abs(x - cx2) <= 45;
      if (in1 || in2) {
        const p = (y * size + x) * 3;
        rgb[p] = in1 ? 235 : 180;
        rgb[p + 1] = in2 ? 235 : 140;
        rgb[p + 2] = 200;
      }
    }
  }
  return rgb;
}

describe("tracking advanced", () => {
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("detects hard cuts with zero false positives and computes affected re-prompt ranges", () => {
    const f0 = new Uint8Array(512 * 3).fill(20);
    const f1 = new Uint8Array(512 * 3).fill(24);
    const f2 = new Uint8Array(512 * 3).fill(230);
    const f3 = new Uint8Array(512 * 3).fill(225);
    expect(detectHardCuts([f0, f1, f2, f3], 0.35)).toEqual([2]);
    expect(computeAffectedRange([0, 12], 4, "forward", 0, 20)).toEqual({ from: 4, to: 11 });
    expect(computeAffectedRange([0, 12], 8, "backward", 0, 20)).toEqual({ from: 1, to: 8 });
    expect(isObjectLost(-3.0, 500, 500)).toBe("low-score");
    expect(isObjectLost(2.0, 0, 500)).toBe("empty");
  });

  it("tracks bidirectional, shares encoder for 2 objects (<2x time), and preserves outside frames on re-track", async () => {
    const modelsRoot = join(process.cwd(), "resources", "models");
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const embeddings = new EmbeddingService(manager, modelsRoot, "balanced");
    const decoder = new MaskDecoderService(manager, embeddings, modelsRoot, "balanced");
    const store = new MaskCacheStore(dir, 128);
    const tracker = new VideoTracker(manager, embeddings, decoder, store, modelsRoot, "balanced");

    const single = await trackMultiObject({
      manager,
      embeddings,
      decoder,
      maskStore: store,
      modelsRoot,
      clipId: "c-single",
      objects: [{ objectId: "o1", promptHash: "h1", promptsByFrame: new Map([[0, { points: [{ x: 150, y: 256, label: 1 }], strokes: [] }]]) }],
      startFrame: 0,
      endFrame: 5,
      sourceWidth: 512,
      sourceHeight: 512,
      loadRgb: async (f) => makeTwoObjectFrame(f),
    });

    embeddings.cache.clear();
    const dual = await trackMultiObject({
      manager,
      embeddings,
      decoder,
      maskStore: store,
      modelsRoot,
      clipId: "c-dual",
      objects: [
        { objectId: "o1", promptHash: "h1", promptsByFrame: new Map([[0, { points: [{ x: 150, y: 256, label: 1 }], strokes: [] }]]) },
        { objectId: "o2", promptHash: "h2", promptsByFrame: new Map([[0, { points: [{ x: 360, y: 256, label: 1 }], strokes: [] }]]) },
      ],
      startFrame: 0,
      endFrame: 5,
      sourceWidth: 512,
      sourceHeight: 512,
      loadRgb: async (f) => makeTwoObjectFrame(f),
    });
    const ratio = dual.elapsedMs / Math.max(1, single.elapsedMs);
    console.log("MULTI_OBJECT_RATIO", ratio.toFixed(2));
    expect(ratio).toBeLessThan(2.0);

    const bi = await trackBidirectional(tracker, {
      clipId: "c-bi",
      objectId: "o1",
      promptHash: "h1",
      anchorFrame: 3,
      minFrame: 0,
      maxFrame: 5,
      sourceWidth: 512,
      sourceHeight: 512,
      promptsByFrame: new Map([[3, { points: [{ x: 180, y: 256, label: 1 }], strokes: [] }]]),
      loadRgb: async (f) => makeTwoObjectFrame(f),
    });
    expect(bi.forwardFrames).toBe(3);
    expect(bi.backwardFrames).toBe(4);

    const beforeOutside = Buffer.from(store.read("c-bi", "o1", 0)!.mask);
    store.invalidate("c-bi", "o1", 4, 5);
    await tracker.trackRange({
      clipId: "c-bi",
      objectId: "o1",
      promptHash: "h2",
      startFrame: 4,
      endFrame: 5,
      sourceWidth: 512,
      sourceHeight: 512,
      promptsByFrame: new Map([[4, { points: [{ x: 190, y: 256, label: 1 }], strokes: [] }]]),
      loadRgb: async (f) => makeTwoObjectFrame(f),
    });
    const afterOutside = Buffer.from(store.read("c-bi", "o1", 0)!.mask);
    expect(afterOutside.equals(beforeOutside)).toBe(true);
    await manager.unloadAll();
  });
});
