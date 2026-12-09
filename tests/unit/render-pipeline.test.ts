import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_REFINE_SETTINGS } from "../../shared/refine-params";
import { probeCapabilities, resolveBinaries } from "../../electron/engine/ffmpeg";
import { InferenceManager } from "../../electron/engine/infer/manager";
import { MaskCacheStore } from "../../electron/engine/masks/store";
import { MattingService } from "../../electron/engine/refine/matting";
import { verifyProresOutput } from "../../electron/engine/encode-prores";
import { verifySequenceOutput } from "../../electron/engine/encode-formats";
import { verifyWebmOutput } from "../../electron/engine/encode-webm";
import { AlphaCache } from "../../electron/engine/render/alpha-cache";
import { runRenderPipeline } from "../../electron/engine/render/pipeline";

const binDir = join(process.cwd(), "resources", "bin");
const platformDir = `${process.platform === "win32" ? "win" : "mac"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const available = existsSync(join(binDir, platformDir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"));
const binaries = available ? resolveBinaries(binDir) : null;
const workDir = mkdtempSync(join(tmpdir(), "bgremover-pipeline-"));

describe.skipIf(!binaries)("render pipeline orchestrator", () => {
  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("renders ProRes 4444 and PNG16 with alpha cache resume", async () => {
    const caps = await probeCapabilities(binaries!, workDir);
    const maskStore = new MaskCacheStore(join(workDir, "masks"));
    const alphaCache = new AlphaCache(join(workDir, "alpha"));
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const matting = new MattingService(manager, join(process.cwd(), "resources", "models"), "balanced");

    const width = 64;
    const height = 48;
    const frameCount = 4;
    const fullMask = new Uint8Array(256 * 256).fill(255);
    for (let f = 0; f < frameCount; f += 1) {
      maskStore.write("clip-p34", "obj-1", {
        frame: f,
        width: 256,
        height: 256,
        bbox: { x: 0, y: 0, width: 256, height: 256 },
        score: 0.99,
        state: "prompted",
        modelId: "sam2.1-tiny-video",
        promptHash: "h1",
        mask: fullMask,
      });
    }

    const srcFrame = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i += 1) {
      srcFrame[i * 3] = 200;
      srcFrame[i * 3 + 1] = 100;
      srcFrame[i * 3 + 2] = 50;
    }

    const movOut = join(workDir, "out.mov");
    const report1 = await runRenderPipeline({
      ffmpeg: binaries!.ffmpeg,
      capabilities: caps,
      clipId: "clip-p34",
      objectIds: ["obj-1"],
      outputFormat: "prores4444",
      outputPath: movOut,
      width,
      height,
      fps: { num: 24, den: 1 },
      startFrame: 0,
      endFrame: frameCount - 1,
      bitDepth: 8,
      timecode: "01:00:00:00",
      refine: { ...DEFAULT_REFINE_SETTINGS, tier: "fast", decontaminate: false, stabilize: false },
      background: { kind: "transparent" },
      maskStore,
      matting,
      alphaCache,
      loadSourceRgb: async () => srcFrame,
    });
    expect(report1.framesOut).toBe(frameCount);
    expect(report1.cacheHits).toBe(0);
    const verifiedMov = await verifyProresOutput(binaries!, movOut, {
      frameCount,
      width,
      height,
      timecode: "01:00:00:00",
    });
    expect(verifiedMov.sampledAlpha[0]?.min).toBeGreaterThanOrEqual(253);

    const pngDir = join(workDir, "png16");
    const report2 = await runRenderPipeline({
      ffmpeg: binaries!.ffmpeg,
      capabilities: caps,
      clipId: "clip-p34",
      objectIds: ["obj-1"],
      outputFormat: "png16",
      outputPath: pngDir,
      width,
      height,
      fps: { num: 24, den: 1 },
      startFrame: 0,
      endFrame: frameCount - 1,
      bitDepth: 8,
      refine: { ...DEFAULT_REFINE_SETTINGS, tier: "fast", decontaminate: false, stabilize: false },
      background: { kind: "transparent" },
      maskStore,
      matting,
      alphaCache,
      loadSourceRgb: async () => srcFrame,
    });
    expect(report2.framesOut).toBe(frameCount);
    expect(report2.cacheHits).toBe(frameCount);
    const verifiedSeq = await verifySequenceOutput(binaries!, pngDir, "png", { frameCount, width, height });
    expect(verifiedSeq.alphaSample.min).toBeGreaterThanOrEqual(253);
  });

  it("renders Transparent WebM VP9 alpha video with preserved background transparency", async () => {
    const caps = await probeCapabilities(binaries!, workDir);
    const maskStore = new MaskCacheStore(join(workDir, "masks-webm"));
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const matting = new MattingService(manager, join(process.cwd(), "resources", "models"), "balanced");
    const width = 64;
    const height = 48;
    const frameCount = 4;
    const partialMask = new Uint8Array(256 * 256);
    for (let y = 64; y < 192; y += 1) {
      for (let x = 64; x < 192; x += 1) partialMask[y * 256 + x] = 255;
    }
    for (let f = 0; f < frameCount; f += 1) {
      maskStore.write("clip-webm", "obj-1", {
        frame: f,
        width: 256,
        height: 256,
        bbox: { x: 64, y: 64, width: 128, height: 128 },
        score: 0.99,
        state: "prompted",
        modelId: "sam2.1-tiny-video",
        promptHash: "hw1",
        mask: partialMask,
      });
    }
    const srcFrame = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i += 1) {
      srcFrame[i * 3] = 220;
      srcFrame[i * 3 + 1] = 160;
      srcFrame[i * 3 + 2] = 90;
    }
    const webmOut = join(workDir, "cutout.webm");
    const report = await runRenderPipeline({
      ffmpeg: binaries!.ffmpeg,
      capabilities: caps,
      clipId: "clip-webm",
      objectIds: ["obj-1"],
      outputFormat: "webm",
      outputPath: webmOut,
      width,
      height,
      fps: { num: 24, den: 1 },
      startFrame: 0,
      endFrame: frameCount - 1,
      bitDepth: 8,
      refine: { ...DEFAULT_REFINE_SETTINGS, tier: "fast", decontaminate: false, stabilize: false },
      background: { kind: "transparent" },
      maskStore,
      matting,
      loadSourceRgb: async () => srcFrame,
    });
    expect(report.framesOut).toBe(frameCount);
    const verified = await verifyWebmOutput(binaries!, webmOut, { frameCount, width, height });
    expect(verified.alphaSample.min).toBeLessThanOrEqual(5);
    expect(verified.alphaSample.max).toBeGreaterThanOrEqual(245);
  });
});
