import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { InferenceManager } from "../../electron/engine/infer/manager";
import { MaskCacheStore } from "../../electron/engine/masks/store";
import { MaskDecoderService } from "../../electron/engine/seg/decoder";
import { EmbeddingService } from "../../electron/engine/seg/embeddings";
import { trackBidirectional } from "../../electron/engine/track/advanced";
import { VideoTracker } from "../../electron/engine/track/tracker";

const dir = mkdtempSync(join(tmpdir(), "bgremover-bidir-"));

function makeSquareFrame(frame: number): Uint8Array {
  const size = 512;
  const cx = 220 + frame * 6;
  const cy = 256;
  const half = 56;
  const rgb = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const inside = x >= cx - half && x <= cx + half && y >= cy - half && y <= cy + half;
      const v = inside ? 235 : 25;
      const p = (y * size + x) * 3;
      rgb[p] = v;
      rgb[p + 1] = v;
      rgb[p + 2] = v;
    }
  }
  return rgb;
}

describe("bidirectional tracking", () => {
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("emits onPhase before forward and backward tracking ranges and covers every frame", async () => {
    const modelsRoot = join(process.cwd(), "resources", "models");
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const embeddings = new EmbeddingService(manager, modelsRoot, "balanced");
    const decoder = new MaskDecoderService(manager, embeddings, modelsRoot, "balanced");
    const store = new MaskCacheStore(dir, 64);
    const tracker = new VideoTracker(manager, embeddings, decoder, store, modelsRoot, "balanced");

    const phases: Array<{ phase: string; start: number; end: number }> = [];
    const anchor = 4;
    const promptsByFrame = new Map([
      [anchor, { points: [{ x: 220 + anchor * 6, y: 256, label: 1 as const }], strokes: [] }],
    ]);

    const res = await trackBidirectional(tracker, {
      clipId: "clip-bidir",
      objectId: "obj-1",
      promptHash: "bidir-1",
      anchorFrame: anchor,
      minFrame: 0,
      maxFrame: 8,
      sourceWidth: 512,
      sourceHeight: 512,
      promptsByFrame,
      loadRgb: async (f) => makeSquareFrame(f),
      onPhase: async (phase, startFrame, endFrame) => {
        phases.push({ phase, start: startFrame, end: endFrame });
      },
    });

    expect(phases).toEqual([
      { phase: "forward", start: 4, end: 8 },
      { phase: "backward", start: 4, end: 0 },
    ]);
    expect(res.forwardFrames).toBe(5);
    expect(res.backwardFrames).toBe(5);
    for (let f = 0; f <= 8; f += 1) {
      expect(store.read("clip-bidir", "obj-1", f)).not.toBeNull();
    }
    await manager.unloadAll();
  }, 60_000);
});
