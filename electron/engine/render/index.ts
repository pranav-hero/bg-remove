import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "../../../shared/app-error";
import type { BackgroundSource } from "../../../shared/background";
import type { Rational } from "../../../shared/clip";
import type { EngineInitConfig } from "../../../shared/engine-protocol";
import type { OutputFormat } from "../../../shared/output-naming";
import type { RefineSettings } from "../../../shared/refine-params";
import { muxAudioIntoVideo } from "../encode-audio";
import { verifySequenceOutput } from "../encode-formats";
import { verifyProresOutput } from "../encode-prores";
import { probeCapabilities, resolveBinaries, runBinaryBuffer } from "../ffmpeg";
import type { Binaries } from "../ffmpeg";
import type { MethodMap } from "../media";
import { MattingService } from "../refine/matting";
import { getInferenceManager, getMaskStore } from "../seg";
import { AlphaCache } from "./alpha-cache";
import { runRenderPipeline } from "./pipeline";
import type { RenderReport } from "./pipeline";

interface RenderParams {
  clipId: string;
  sourcePath: string;
  outputPath: string;
  outputFormat: OutputFormat;
  objectIds: string[];
  width: number;
  height: number;
  fps: Rational;
  startFrame: number;
  endFrame: number;
  bitDepth: number;
  timecode?: string | null;
  refine: RefineSettings;
  background: BackgroundSource;
  includeAudio: boolean;
  audioOffsetSec?: number;
}

const videoFormats = new Set<OutputFormat>(["prores4444", "prores4444xq", "matte-mov", "prores422hq", "h264", "h265"]);
const sequenceFormats = new Set<OutputFormat>(["png16", "tiff16", "exr16", "matte-seq"]);

function isSequence(format: OutputFormat): boolean {
  return sequenceFormats.has(format);
}

async function sourceFrame(
  binaries: Binaries,
  params: { input: string; frame: number; fpsNum: number; fpsDen: number; width: number; height: number; bitDepth: number },
  signal: AbortSignal,
): Promise<Uint8Array | Uint16Array> {
  const seek = Math.max(0, (params.frame * params.fpsDen) / params.fpsNum - 0.001);
  const wide = params.bitDepth > 8;
  const pixFmt = wide ? "rgb48le" : "rgb24";
  const { buffer } = await runBinaryBuffer(
    binaries.ffmpeg,
    [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      seek.toFixed(6),
      "-i",
      params.input,
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      pixFmt,
      "pipe:1",
    ],
    signal,
  );
  const expected = params.width * params.height * 3 * (wide ? 2 : 1);
  if (buffer.byteLength !== expected) {
    throw new AppError("E_IO", `source frame size ${buffer.byteLength} != ${expected} at frame ${params.frame}`, true);
  }
  if (wide) return new Uint16Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  return new Uint8Array(buffer);
}

async function outputSize(path: string, format: OutputFormat): Promise<number> {
  if (!isSequence(format)) {
    const info = await stat(path);
    return info.size;
  }
  const files = await readdir(path);
  let total = 0;
  for (const file of files) {
    const info = await stat(join(path, file));
    if (info.isFile()) total += info.size;
  }
  return total;
}

function sequenceExtension(format: OutputFormat): string {
  if (format === "tiff16") return "tif";
  if (format === "exr16") return "exr";
  return "png";
}

export function registerRenderMethods(methods: MethodMap, getInit: () => EngineInitConfig | null): void {
  methods.set("render:run", async (params, signal, requestId) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const options = params as RenderParams;
    if (!videoFormats.has(options.outputFormat) && !sequenceFormats.has(options.outputFormat)) {
      throw new AppError("E_VALIDATION", `unsupported output format ${options.outputFormat}`, false);
    }
    if (options.objectIds.length === 0) throw new AppError("E_VALIDATION", "no objects to render", false);
    const bins = resolveBinaries(init.paths.binDir);
    const capabilities = await probeCapabilities(bins, init.paths.cache);
    const maskStore = getMaskStore(init);
    const matting = new MattingService(getInferenceManager(), init.paths.modelsDir, init.resourceMode);
    const alphaCache = new AlphaCache(join(init.paths.cache, "alpha"));
    const started = performance.now();
    const total = Math.max(1, options.endFrame - options.startFrame + 1);

    const report = await runRenderPipeline({
      ffmpeg: bins.ffmpeg,
      capabilities,
      clipId: options.clipId,
      objectIds: options.objectIds,
      outputFormat: options.outputFormat,
      outputPath: options.outputPath,
      width: options.width,
      height: options.height,
      fps: options.fps,
      startFrame: options.startFrame,
      endFrame: options.endFrame,
      bitDepth: options.bitDepth,
      timecode: options.timecode ?? null,
      refine: options.refine,
      background: options.background,
      maskStore,
      matting,
      alphaCache,
      loadSourceRgb: (frame) =>
        sourceFrame(
          bins,
          {
            input: options.sourcePath,
            frame,
            fpsNum: options.fps.num,
            fpsDen: options.fps.den,
            width: options.width,
            height: options.height,
            bitDepth: options.bitDepth,
          },
          signal,
        ),
      onProgress: (info) => {
        const elapsed = Math.max(0.001, (performance.now() - started) / 1000);
        const fps = info.completed / elapsed;
        process.parentPort?.postMessage({
          kind: "event",
          method: "progress",
          params: {
            id: options.clipId,
            requestId,
            frame: info.frame,
            completed: info.completed,
            total: info.total,
            fps,
            etaSec: (info.total - info.completed) / Math.max(0.01, fps),
            percent: info.completed / Math.max(1, info.total),
          },
        });
      },
      signal,
    });

    if (report.framesOut !== total) {
      throw new AppError("E_ENCODER", `rendered ${report.framesOut} of ${total} frames`, false);
    }

    if (options.includeAudio && videoFormats.has(options.outputFormat)) {
      try {
        await muxAudioIntoVideo(bins.ffmpeg, options.outputPath, options.sourcePath, options.outputPath, {
          audioStartOffsetSec: options.audioOffsetSec ?? 0,
          audioTrimSec: options.startFrame / (options.fps.num / options.fps.den),
          preferPcmForMov: true,
          signal,
        });
      } catch {
        await muxAudioIntoVideo(bins.ffmpeg, options.outputPath, options.sourcePath, options.outputPath, {
          audioStartOffsetSec: options.audioOffsetSec ?? 0,
          audioTrimSec: options.startFrame / (options.fps.num / options.fps.den),
          signal,
        }).catch(() => undefined);
      }
    }

    if (options.outputFormat === "prores4444" || options.outputFormat === "prores4444xq" || options.outputFormat === "matte-mov") {
      await verifyProresOutput(bins, options.outputPath, {
        frameCount: total,
        width: options.width,
        height: options.height,
        timecode: options.timecode ?? null,
      });
    } else if (isSequence(options.outputFormat)) {
      await verifySequenceOutput(bins, options.outputPath, sequenceExtension(options.outputFormat), {
        frameCount: total,
        width: options.width,
        height: options.height,
      });
    }

    return {
      outputPath: options.outputPath,
      framesOut: report.framesOut,
      bytes: await outputSize(options.outputPath, options.outputFormat),
      verified: true,
      report: report as RenderReport,
    };
  });

}
