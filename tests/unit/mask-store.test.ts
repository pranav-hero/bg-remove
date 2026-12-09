import { appendFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MaskCacheStore } from "../../electron/engine/masks/store";

const dir = mkdtempSync(join(tmpdir(), "bgremover-maskstore-"));

function makeMask(seed: number): Uint8Array {
  const buf = new Uint8Array(256 * 256);
  for (let y = 40; y < 210; y += 1) {
    for (let x = 50 + (seed % 10); x < 200; x += 1) {
      buf[y * 256 + x] = 255;
    }
  }
  return buf;
}

describe("mask cache store", () => {
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips compressed masks under 30 KB/frame, reads <= 5 ms, invalidates, and recovers from partial chunk", () => {
    const store = new MaskCacheStore(dir, 64);
    const sizes: number[] = [];
    for (let frame = 0; frame < 20; frame += 1) {
      const written = store.write("clip-1", "obj-1", {
        frame,
        width: 256,
        height: 256,
        bbox: { x: 50, y: 40, width: 150, height: 170 },
        score: 0.96,
        state: frame === 0 ? "prompted" : "tracked",
        modelId: "sam2.1-tiny-video",
        promptHash: "h1",
        mask: makeMask(frame),
        brushStrokes: frame === 5 ? [{ mode: "erase", radiusPx: 20, points: [{ x: 960, y: 540 }] }] : undefined,
        sourceWidth: 1920,
        sourceHeight: 1080,
      });
      sizes.push(written.compressedBytes);
    }

    const avgBytes = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    console.log("MASK_COMPRESSED_AVG_BYTES", Math.round(avgBytes));
    expect(avgBytes).toBeLessThanOrEqual(30 * 1024);

    const readTimes: number[] = [];
    for (let frame = 0; frame < 20; frame += 1) {
      const t0 = performance.now();
      const rec = store.read("clip-1", "obj-1", frame);
      readTimes.push(performance.now() - t0);
      expect(rec).not.toBeNull();
    }
    readTimes.sort((a, b) => a - b);
    const readP95 = readTimes[Math.floor(readTimes.length * 0.95)] ?? 0;
    console.log("MASK_READ_P95_MS", readP95.toFixed(3));
    expect(readP95).toBeLessThanOrEqual(5);

    const brushed = store.read("clip-1", "obj-1", 5);
    expect(brushed?.mask[128 * 256 + 128]).toBe(0);

    const chunkFile = join(dir, "clip-1", "obj-1", "chunk-00000.bin");
    appendFileSync(chunkFile, Buffer.from("PARTIAL_CRASH_BYTES"));
    const coldStore = new MaskCacheStore(dir, 64);
    expect(coldStore.read("clip-1", "obj-1", 19)?.frame).toBe(19);

    const invalidated = coldStore.invalidate("clip-1", "obj-1", 10, 19);
    expect(invalidated).toBe(10);
    expect(coldStore.read("clip-1", "obj-1", 10)?.state).toBe("stale");
    expect(coldStore.coverage("clip-1", "obj-1").length).toBe(20);

    coldStore.deleteObject("clip-1", "obj-1");
    expect(coldStore.coverage("clip-1", "obj-1").length).toBe(0);
  });

  it("rewrites overwritten frames without appending duplicate chunk records", () => {
    const compactStore = new MaskCacheStore(dir, 64);
    for (let k = 0; k < 2; k += 1) {
      compactStore.write("clip-compact", "obj-1", {
        frame: k,
        width: 128,
        height: 128,
        bbox: { x: 20, y: 20, width: 60, height: 60 },
        score: 0.9,
        state: "prompted",
        modelId: "sam2.1-tiny-video",
        promptHash: "h00",
        mask: new Uint8Array(128 * 128).fill(255),
      });
    }
    const chunkPath = join(dir, "clip-compact", "obj-1", "chunk-00000.bin");
    const sizeAfterInitial = statSync(chunkPath).size;
    for (let i = 10; i < 22; i += 1) {
      compactStore.write("clip-compact", "obj-1", {
        frame: 1,
        width: 128,
        height: 128,
        bbox: { x: 20, y: 20, width: 60, height: 60 },
        score: 0.95,
        state: "prompted",
        modelId: "sam2.1-tiny-video",
        promptHash: `h${i}`,
        mask: new Uint8Array(128 * 128).fill(255),
      });
    }
    expect(statSync(chunkPath).size).toBeLessThan(sizeAfterInitial + 32);
    expect(compactStore.coverage("clip-compact", "obj-1").length).toBe(2);
    expect(compactStore.read("clip-compact", "obj-1", 1)?.promptHash).toBe("h21");
  });
});
