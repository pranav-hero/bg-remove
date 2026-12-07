import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { InferenceManager } from "../../electron/engine/infer/manager";
import { MaskCacheStore } from "../../electron/engine/masks/store";
import { MaskDecoderService } from "../../electron/engine/seg/decoder";
import { EmbeddingService } from "../../electron/engine/seg/embeddings";
import { VideoTracker } from "../../electron/engine/track/tracker";

const dir = mkdtempSync(join(tmpdir(), "bgremover-track-"));

function makeMovingFrame(frame: number): { rgb: Uint8Array; gtLowRes: Uint8Array; gtHighRes: Uint8Array; cx: number; cy: number } {
  const size = 512;
  const cx = 180 + frame * 8;
  const cy = 256;
  const half = 64;
  const rgb = new Uint8Array(size * size * 3);
  const gtLowRes = new Uint8Array(256 * 256);
  const gtHighRes = new Uint8Array(512 * 512);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const inside = x >= cx - half && x <= cx + half && y >= cy - half && y <= cy + half;
      const val = inside ? 235 : 25;
      const p = (y * size + x) * 3;
      rgb[p] = val;
      rgb[p + 1] = val;
      rgb[p + 2] = val;
      if (inside) {
        gtLowRes[Math.floor(y / 2) * 256 + Math.floor(x / 2)] = 255;
        gtHighRes[y * 512 + x] = 255;
      }
    }
  }
  return { rgb, gtLowRes, gtHighRes, cx, cy };
}

function groundTruthFor(frame: number, width: number, height: number): Uint8Array {
  const { gtLowRes, gtHighRes } = makeMovingFrame(frame);
  return width === 256 && height === 256 ? gtLowRes : width === 512 && height === 512 ? gtHighRes : gtLowRes;
}

function binaryIoU(a: Uint8Array, b: Uint8Array): number {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i += 1) {
    const pa = (a[i] ?? 0) >= 128;
    const pb = (b[i] ?? 0) >= 128;
    if (pa && pb) inter += 1;
    if (pa || pb) union += 1;
  }
  return union === 0 ? 1 : inter / union;
}

describe("tracking core", () => {
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("tracks moving shape across 15 frames with IoU >= 0.9 and deterministic cancel/resume", async () => {
    const modelsRoot = join(process.cwd(), "resources", "models");
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const embeddings = new EmbeddingService(manager, modelsRoot, "balanced");
    const decoder = new MaskDecoderService(manager, embeddings, modelsRoot, "balanced");
    const store = new MaskCacheStore(dir, 64);
    const tracker = new VideoTracker(manager, embeddings, decoder, store, modelsRoot, "balanced");

    const frames = 15;
    const promptsByFrame = new Map([[0, { points: [{ x: 180, y: 256, label: 1 as const }], strokes: [] }]]);

    const res = await tracker.trackRange({
      clipId: "clip-track",
      objectId: "obj-1",
      promptHash: "p1",
      startFrame: 0,
      endFrame: frames - 1,
      sourceWidth: 512,
      sourceHeight: 512,
      promptsByFrame,
      loadRgb: async (f) => makeMovingFrame(f).rgb,
    });
    expect(res.frames).toBe(frames);
    console.log("TRACK_IDLE_PCT", res.inferenceIdlePct.toFixed(1));

    for (let f = 0; f < frames; f += 1) {
      const rec = store.read("clip-track", "obj-1", f);
      expect(rec).not.toBeNull();
      const iou = binaryIoU(rec!.mask, groundTruthFor(f, rec!.width, rec!.height));
      expect(iou).toBeGreaterThanOrEqual(0.9);
    }

    const controller = new AbortController();
    await expect(
      tracker.trackRange({
        clipId: "clip-resume",
        objectId: "obj-1",
        promptHash: "p1",
        startFrame: 0,
        endFrame: 9,
        sourceWidth: 512,
        sourceHeight: 512,
        promptsByFrame,
        signal: controller.signal,
        loadRgb: async (f) => {
          if (f === 5) controller.abort();
          return makeMovingFrame(f).rgb;
        },
      }),
    ).rejects.toMatchObject({ code: "E_CANCELED" });

    const lastStored = store.coverage("clip-resume", "obj-1").at(-1)?.frame ?? 0;
    expect(lastStored).toBeGreaterThanOrEqual(3);
    await tracker.trackRange({
      clipId: "clip-resume",
      objectId: "obj-1",
      promptHash: "p1",
      startFrame: lastStored,
      endFrame: 9,
      sourceWidth: 512,
      sourceHeight: 512,
      promptsByFrame: new Map(),
      loadRgb: async (f) => makeMovingFrame(f).rgb,
    });

    for (let f = 0; f <= 9; f += 1) {
      const a = store.read("clip-track", "obj-1", f)!.mask;
      const b = store.read("clip-resume", "obj-1", f)!.mask;
      expect(binaryIoU(a, b)).toBeGreaterThanOrEqual(0.95);
    }
    await manager.unloadAll();
  }, 60_000);
});
