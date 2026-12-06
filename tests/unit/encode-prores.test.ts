import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveBinaries, runBinaryBuffer } from "../../electron/engine/ffmpeg";
import { createProresSession, verifyProresOutput } from "../../electron/engine/encode-prores";

const binDir = join(process.cwd(), "resources", "bin");
const platformDir = `${process.platform === "win32" ? "win" : "mac"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const available = existsSync(join(binDir, platformDir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"));
const binaries = available ? resolveBinaries(binDir) : null;
const workDir = mkdtempSync(join(tmpdir(), "bgremover-prores-"));

function makeRgbaGradientFrame(width: number, height: number, frameIndex: number): Buffer {
  const buf = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const alpha = Math.round((x / Math.max(1, width - 1)) * 255);
      buf[i] = (40 + frameIndex * 20) & 0xff;
      buf[i + 1] = Math.round((y / Math.max(1, height - 1)) * 200);
      buf[i + 2] = 180;
      buf[i + 3] = alpha;
    }
  }
  return buf;
}

function makeRgba64GradientFrame(width: number, height: number): Buffer {
  const buf = Buffer.allocUnsafe(width * height * 8);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 8;
      const alpha = Math.round((x / Math.max(1, width - 1)) * 65535);
      buf.writeUInt16LE(30000, i);
      buf.writeUInt16LE(45000, i + 2);
      buf.writeUInt16LE(20000, i + 4);
      buf.writeUInt16LE(alpha, i + 6);
    }
  }
  return buf;
}

describe.skipIf(!binaries)("prores 4444 encoder", () => {
  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("encodes 8-bit RGBA gradient with exact frame count, timecode, and alpha", async () => {
    const out = join(workDir, "gradient-8bit.mov");
    const width = 128;
    const height = 72;
    const frameCount = 6;
    const session = await createProresSession({
      ffmpeg: binaries!.ffmpeg,
      outputPath: out,
      width,
      height,
      fps: { num: 24, den: 1 },
      frameCount,
      bitDepth: 8,
      timecode: "01:00:00:00",
      colorPrimaries: "bt709",
      colorTransfer: "bt709",
      colorMatrix: "bt709",
      threads: 2,
    });
    for (let index = 0; index < frameCount; index += 1) {
      await session.writeFrame(makeRgbaGradientFrame(width, height, index));
    }
    await session.finish();

    const verified = await verifyProresOutput(binaries!, out, {
      frameCount,
      width,
      height,
      timecode: "01:00:00:00",
    });
    expect(verified.pixFmt).toMatch(/^yuva444p(10|12)le$/);
    expect(verified.hasAlpha).toBe(true);
    expect(verified.timecode).toBe("01:00:00:00");
    for (const sample of verified.sampledAlpha) {
      expect(sample.min).toBeLessThanOrEqual(2);
      expect(sample.max).toBeGreaterThanOrEqual(253);
    }

    const { buffer } = await runBinaryBuffer(binaries!.ffmpeg, [
      "-v",
      "error",
      "-i",
      out,
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "pipe:1",
    ]);
    const row = Math.floor(height / 2);
    let maxError = 0;
    for (let x = 0; x < width; x += 1) {
      const expectedAlpha = Math.round((x / (width - 1)) * 255);
      const actualAlpha = buffer[(row * width + x) * 4 + 3] ?? 0;
      maxError = Math.max(maxError, Math.abs(actualAlpha - expectedAlpha));
    }
    expect(maxError).toBeLessThanOrEqual(2);
  });

  it("encodes 16-bit RGBA64LE gradient with alpha extremes", async () => {
    const out = join(workDir, "gradient-16bit.mov");
    const width = 96;
    const height = 64;
    const frameCount = 4;
    const session = await createProresSession({
      ffmpeg: binaries!.ffmpeg,
      outputPath: out,
      width,
      height,
      fps: { num: 30000, den: 1001 },
      frameCount,
      bitDepth: 10,
      threads: 2,
    });
    const frame = makeRgba64GradientFrame(width, height);
    for (let index = 0; index < frameCount; index += 1) {
      await session.writeFrame(frame);
    }
    await session.finish();

    const verified = await verifyProresOutput(binaries!, out, { frameCount, width, height });
    expect(verified.pixFmt).toMatch(/^yuva444p(10|12)le$/);
    for (const sample of verified.sampledAlpha) {
      expect(sample.min).toBeLessThanOrEqual(2);
      expect(sample.max).toBeGreaterThanOrEqual(253);
    }
  });

  it("cancels mid-encode and leaves no partial output file", async () => {
    const cancelDir = mkdtempSync(join(workDir, "cancel-"));
    const out = join(cancelDir, "canceled.mov");
    const controller = new AbortController();
    const session = await createProresSession({
      ffmpeg: binaries!.ffmpeg,
      outputPath: out,
      width: 128,
      height: 72,
      fps: { num: 24, den: 1 },
      frameCount: 30,
      bitDepth: 8,
      signal: controller.signal,
    });
    const frame = makeRgbaGradientFrame(128, 72, 0);
    await session.writeFrame(frame);
    controller.abort();
    await expect(session.finish()).rejects.toMatchObject({ code: "E_CANCELED" });
    expect(existsSync(out)).toBe(false);
    expect(readdirSync(cancelDir)).toEqual([]);
  });
});
