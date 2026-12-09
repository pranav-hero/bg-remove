import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FramePool, streamFrames, streamFramesReverse, streamFullResFrames } from "../../electron/engine/frames";
import { letterboxRect } from "../../shared/geometry";

const binDir = join(process.cwd(), "resources", "bin");
const platformDir = `${process.platform === "win32" ? "win" : "mac"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const suffix = process.platform === "win32" ? ".exe" : "";
const ffmpeg = join(binDir, platformDir, `ffmpeg${suffix}`);
const fixture = join(process.cwd(), "tests", "fixtures", "markers-30.mp4");
const longFixture = join(process.cwd(), "tests", "fixtures", "markers-1000.mp4");
const available = existsSync(ffmpeg) && existsSync(fixture);
const fps = { num: 30, den: 1 };

function markerValue(data: Buffer, width: number): number {
  const box = letterboxRect(320, 180, width);
  const y = Math.floor(box.y + box.height / 2);
  let value = 0;
  for (let bit = 0; bit < 8; bit += 1) {
    const x = Math.floor(box.x + ((bit + 0.5) / 8) * box.width);
    if ((data[(y * width + x) * 3] ?? 0) > 128) value |= 1 << bit;
  }
  return value;
}

describe.skipIf(!available)("frame streams", () => {
  it("delivers identical forward and reverse frames per index", async () => {
    const forward = new Map<number, Buffer>();
    for await (const frame of streamFrames({
      ffmpeg,
      input: fixture,
      start: 40,
      end: 90,
      fps,
      modelSize: 128,
      sourceWidth: 320,
      sourceHeight: 180,
    })) {
      forward.set(frame.index, Buffer.from(frame.data));
      frame.release();
    }
    const reverse = new Map<number, Buffer>();
    for await (const frame of streamFramesReverse({
      ffmpeg,
      input: fixture,
      start: 40,
      end: 90,
      fps,
      modelSize: 128,
      sourceWidth: 320,
      sourceHeight: 180,
      chunkSize: 8,
    })) {
      reverse.set(frame.index, Buffer.from(frame.data));
      frame.release();
    }
    expect(forward.size).toBe(51);
    expect(reverse.size).toBe(51);
    const indexOrder = [...reverse.keys()];
    expect(indexOrder).toEqual([...indexOrder].sort((a, b) => b - a));
    for (const [index, buffer] of forward) {
      expect(reverse.get(index)?.equals(buffer)).toBe(true);
    }
  });

  it("matches the fixture frame markers", async () => {
    let checked = 0;
    for await (const frame of streamFrames({
      ffmpeg,
      input: fixture,
      start: 0,
      end: 239,
      fps,
      modelSize: 320,
      sourceWidth: 320,
      sourceHeight: 180,
      pool: new FramePool(320 * 320 * 3, 4),
    })) {
      expect(markerValue(frame.data, frame.width)).toBe(frame.index);
      checked += 1;
      frame.release();
    }
    expect(checked).toBe(240);
  });

  it("fails integrity when a range exceeds the clip", async () => {
    const run = async () => {
      for await (const frame of streamFrames({
        ffmpeg,
        input: fixture,
        start: 230,
        end: 250,
        fps,
        modelSize: 64,
        sourceWidth: 320,
        sourceHeight: 180,
      })) {
        frame.release();
      }
    };
    await expect(run()).rejects.toMatchObject({ code: "E_ENGINE" });
  });

  it("decodes full-resolution 8-bit frames from the original", async () => {
    let count = 0;
    for await (const frame of streamFullResFrames({
      ffmpeg,
      input: fixture,
      start: 10,
      end: 19,
      fps,
      width: 320,
      height: 180,
      bitDepth: 8,
    })) {
      expect(frame.data.length).toBe(320 * 180 * 3);
      expect(markerValue(frame.data, 320)).toBe(frame.index);
      count += 1;
      frame.release();
    }
    expect(count).toBe(10);
  });

  it("keeps the buffer pool bounded over 1000 frames", async () => {
    if (!existsSync(longFixture)) return;
    const modelSize = 64;
    const pool = new FramePool(modelSize * modelSize * 3, 6);
    const collect = (globalThis as { gc?: () => void }).gc;
    let baseline = 0;
    let peak = 0;
    let frames = 0;
    for await (const frame of streamFrames({
      ffmpeg,
      input: longFixture,
      start: 0,
      end: 999,
      fps,
      modelSize,
      sourceWidth: 320,
      sourceHeight: 180,
      pool,
    })) {
      frames += 1;
      if (frame.index % 100 === 0) {
        collect?.();
        const usage = process.memoryUsage();
        if (frame.index === 100) baseline = usage.external;
        if (frame.index >= 100) peak = Math.max(peak, usage.external);
      }
      frame.release();
    }
    const growth = baseline > 0 ? (peak - baseline) / baseline : 1;
    console.log(JSON.stringify({ frames, pool: pool.stats(), baseline, peak, growth }));
    expect(frames).toBe(1000);
    expect(pool.stats().allocated).toBeLessThanOrEqual(6);
    expect(growth).toBeLessThan(0.05);
  }, 60_000);

  it("streams full-res 4K frames cleanly without buffer thrash", async () => {
    const fourK = join(process.cwd(), "tests", "fixtures", "counter-4k.mp4");
    if (!existsSync(fourK)) return;
    let count = 0;
    for await (const frame of streamFullResFrames({
      ffmpeg,
      input: fourK,
      start: 0,
      end: 7,
      fps: { num: 24, den: 1 },
      width: 3840,
      height: 2160,
      bitDepth: 8,
    })) {
      expect(frame.data.length).toBe(3840 * 2160 * 3);
      count += 1;
      frame.release();
    }
    expect(count).toBe(8);
  }, 30_000);
});
