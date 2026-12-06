import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { probeCapabilities, resolveBinaries, runBinary } from "../../electron/engine/ffmpeg";
import {
  createCompositeSession,
  createMatteVideoSession,
  createSequenceSession,
  verifySequenceOutput,
} from "../../electron/engine/encode-formats";
import { extractAudioFile, muxAudioIntoVideo } from "../../electron/engine/encode-audio";
import { verifyProresOutput } from "../../electron/engine/encode-prores";

const binDir = join(process.cwd(), "resources", "bin");
const platformDir = `${process.platform === "win32" ? "win" : "mac"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const available = existsSync(join(binDir, platformDir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"));
const binaries = available ? resolveBinaries(binDir) : null;
const workDir = mkdtempSync(join(tmpdir(), "bgremover-formats-"));
const cacheDir = workDir;

function makeRgba64Frame(width: number, height: number): Buffer {
  const buf = Buffer.allocUnsafe(width * height * 8);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 8;
      const alpha = Math.round((x / Math.max(1, width - 1)) * 65535);
      buf.writeUInt16LE(40000, i);
      buf.writeUInt16LE(25000, i + 2);
      buf.writeUInt16LE(50000, i + 4);
      buf.writeUInt16LE(alpha, i + 6);
    }
  }
  return buf;
}

function makeGray16Frame(width: number, height: number): Buffer {
  const buf = Buffer.allocUnsafe(width * height * 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const val = Math.round((x / Math.max(1, width - 1)) * 65535);
      buf.writeUInt16LE(val, (y * width + x) * 2);
    }
  }
  return buf;
}

function makeRgba8Frame(width: number, height: number): Buffer {
  const buf = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      buf[i] = Math.round((x / Math.max(1, width - 1)) * 255);
      buf[i + 1] = 120;
      buf[i + 2] = 200;
      buf[i + 3] = 255;
    }
  }
  return buf;
}

describe.skipIf(!binaries)("format encoders", () => {
  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("encodes 16-bit PNG, TIFF, and EXR RGBA sequences with alpha", async () => {
    const caps = await probeCapabilities(binaries!, cacheDir);
    const width = 64;
    const height = 48;
    const frameCount = 3;
    const frame = makeRgba64Frame(width, height);

    for (const [format, ext] of [
      ["png16", "png"],
      ["tiff16", "tif"],
      ...(caps.exr ? ([["exr16", "exr"]] as const) : []),
    ] as const) {
      const outDir = join(workDir, `seq-${format}`);
      const session = await createSequenceSession({
        ffmpeg: binaries!.ffmpeg,
        capabilities: caps,
        outputDir: outDir,
        prefix: "clip_obj",
        format,
        width,
        height,
        fps: { num: 24, den: 1 },
        frameCount,
        startNumber: 100,
      });
      for (let i = 0; i < frameCount; i += 1) await session.writeFrame(frame);
      await session.finish();

      const verified = await verifySequenceOutput(binaries!, outDir, ext, { frameCount, width, height });
      expect(verified.files[0]).toBe(`clip_obj_000100.${ext}`);
      expect(verified.alphaSample.min).toBeLessThanOrEqual(2);
      expect(verified.alphaSample.max).toBeGreaterThanOrEqual(253);
    }
  });

  it("encodes 16-bit gray matte sequence and matte ProRes 4444 video", async () => {
    const width = 64;
    const height = 48;
    const frameCount = 3;
    const grayFrame = makeGray16Frame(width, height);

    const seqDir = join(workDir, "matte-seq");
    const seqSession = await createSequenceSession({
      ffmpeg: binaries!.ffmpeg,
      outputDir: seqDir,
      prefix: "matte",
      format: "matte-png16",
      width,
      height,
      fps: { num: 24, den: 1 },
      frameCount,
    });
    for (let i = 0; i < frameCount; i += 1) await seqSession.writeFrame(grayFrame);
    await seqSession.finish();
    const seqVerified = await verifySequenceOutput(binaries!, seqDir, "png", { frameCount, width, height });
    expect(seqVerified.pixFmt).toBe("gray16be");
    expect(seqVerified.alphaSample.min).toBeLessThanOrEqual(2);
    expect(seqVerified.alphaSample.max).toBeGreaterThanOrEqual(253);

    const movOut = join(workDir, "matte.mov");
    const movSession = await createMatteVideoSession({
      ffmpeg: binaries!.ffmpeg,
      outputPath: movOut,
      width,
      height,
      fps: { num: 24, den: 1 },
      frameCount,
      bitDepth: 10,
      timecode: "00:00:10:00",
    });
    for (let i = 0; i < frameCount; i += 1) await movSession.writeFrame(grayFrame);
    await movSession.finish();
    const movVerified = await verifyProresOutput(binaries!, movOut, {
      frameCount,
      width,
      height,
      timecode: "00:00:10:00",
    });
    expect(movVerified.sampledAlpha[0]?.min).toBe(255);
    expect(movVerified.sampledAlpha[0]?.max).toBe(255);
  });

  it("encodes composite ProRes 422 HQ and H.264 and muxes audio within 1 frame sync", async () => {
    const caps = await probeCapabilities(binaries!, cacheDir);
    const width = 128;
    const height = 72;
    const frameCount = 12;
    const frame = makeRgba8Frame(width, height);

    const compMov = join(workDir, "comp-422hq.mov");
    const movSession = await createCompositeSession({
      ffmpeg: binaries!.ffmpeg,
      capabilities: caps,
      outputPath: compMov,
      format: "prores422hq",
      preset: "balanced",
      width,
      height,
      fps: { num: 24, den: 1 },
      frameCount,
      bitDepth: 8,
    });
    for (let i = 0; i < frameCount; i += 1) await movSession.writeFrame(frame);
    await movSession.finish();

    const audioFixture = join(process.cwd(), "tests", "fixtures", "counter-audio.mp4");
    const muxedMov = join(workDir, "comp-with-audio.mov");
    await muxAudioIntoVideo(binaries!.ffmpeg, compMov, audioFixture, muxedMov, {
      audioStartOffsetSec: 0.02,
      preferPcmForMov: true,
    });

    const probe = await runBinary(binaries!.ffprobe, {
      args: ["-v", "error", "-print_format", "json", "-show_streams", muxedMov],
      timeoutMs: 30_000,
    });
    const streams = (JSON.parse(probe.stdout) as { streams?: Array<{ codec_type?: string; start_time?: string; duration?: string }> }).streams ?? [];
    const video = streams.find((s) => s.codec_type === "video");
    const audio = streams.find((s) => s.codec_type === "audio");
    expect(video).toBeDefined();
    expect(audio).toBeDefined();
    const syncDelta = Math.abs(Number(audio?.start_time ?? 0) - Number(video?.start_time ?? 0));
    expect(syncDelta).toBeLessThanOrEqual(1 / 24);

    const wavOut = join(workDir, "seq-audio.wav");
    await extractAudioFile(binaries!.ffmpeg, audioFixture, wavOut);
    expect(existsSync(wavOut)).toBe(true);
  });
});
