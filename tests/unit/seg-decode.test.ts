import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelToSource, sourceToModel } from "../../shared/geometry";
import { InferenceManager } from "../../electron/engine/infer/manager";
import { EmbeddingService } from "../../electron/engine/seg/embeddings";
import { MaskDecoderService, applyBrushStrokes } from "../../electron/engine/seg/decoder";

function makeSyntheticBoxRgb(width: number, height: number): { rgb: Uint8Array; gtLowRes: Uint8Array } {
  const rgb = new Uint8Array(width * height * 3);
  const gtLowRes = new Uint8Array(256 * 256);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inBox = x >= 160 && x <= 352 && y >= 156 && y <= 356;
      const idx = (y * width + x) * 3;
      const val = inBox ? 235 : 25;
      rgb[idx] = val;
      rgb[idx + 1] = val;
      rgb[idx + 2] = val;
      const mx = Math.floor((x / width) * 256);
      const my = Math.floor((y / height) * 256);
      if (inBox) gtLowRes[my * 256 + mx] = 255;
    }
  }
  return { rgb, gtLowRes };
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

describe("prompt decoding & selection API", () => {
  it("round-trips source and model coordinates exactly", () => {
    const m = sourceToModel(960, 540, 1920, 1080, 512);
    const s = modelToSource(m.x, m.y, 1920, 1080, 512);
    expect(Math.abs(s.x - 960)).toBeLessThan(0.01);
    expect(Math.abs(s.y - 540)).toBeLessThan(0.01);
  });

  it("decodes positive click >= 0.9 IoU, subtracts negative point, applies brush, and enforces hover epoch", async () => {
    const modelsRoot = join(process.cwd(), "resources", "models");
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const embeddings = new EmbeddingService(manager, modelsRoot, "balanced");
    const decoder = new MaskDecoderService(manager, embeddings, modelsRoot, "balanced");
    const { rgb, gtLowRes } = makeSyntheticBoxRgb(512, 512);

    const prepared = await embeddings.prepareFrame("clip-1", 0, async () => rgb);
    const pos = await decoder.decodeFromEmbeddings(prepared.embeddings, {
      points: [{ x: 960, y: 540, label: 1 }],
      sourceWidth: 1920,
      sourceHeight: 1080,
    });
    const iou = binaryIoU(pos.candidates[0]!.mask, gtLowRes);
    expect(iou).toBeGreaterThanOrEqual(0.9);

    const posWithNeg = await decoder.decodeFromEmbeddings(prepared.embeddings, {
      points: [
        { x: 960, y: 540, label: 1 },
        { x: 960, y: 540, label: 0 },
      ],
      sourceWidth: 1920,
      sourceHeight: 1080,
    });
    const fgCountPos = pos.candidates[0]!.mask.filter((v) => v >= 128).length;
    const fgCountNeg = posWithNeg.candidates[0]!.mask.filter((v) => v >= 128).length;
    expect(fgCountNeg).toBeLessThan(fgCountPos);

    const brushed = new Uint8Array(pos.candidates[0]!.mask);
    applyBrushStrokes(
      brushed,
      256,
      256,
      [
        { mode: "add", radiusPx: 24, points: [{ x: 100, y: 150 }] },
        { mode: "erase", radiusPx: 40, points: [{ x: 960, y: 540 }] },
      ],
      1920,
      1080,
      512,
    );
    expect(brushed[128 * 256 + 128]).toBe(0);

    const hoverResults = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        decoder.decodeHover({
          clipId: "clip-1",
          frame: 0,
          x: 900 + i,
          y: 540,
          sourceWidth: 1920,
          sourceHeight: 1080,
        }),
      ),
    );
    const nonNull = hoverResults.filter((entry) => entry !== null);
    expect(nonNull.length).toBe(1);

    const timings: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const res = await decoder.decodeHover({
        clipId: "clip-1",
        frame: 0,
        x: 960,
        y: 540,
        sourceWidth: 1920,
        sourceHeight: 1080,
      });
      if (res) timings.push(res.decodeMs);
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[Math.floor(timings.length * 0.95)] ?? 0;
    console.log("DECODE_HOVER_P95_MS", p95.toFixed(1));
    expect(p95).toBeLessThanOrEqual(100);
    await manager.unloadAll();
  });
});
