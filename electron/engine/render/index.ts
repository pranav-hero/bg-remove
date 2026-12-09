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
import { verifyWebmOutput } from "../encode-webm";
import { probeCapabilities, resolveBinaries } from "../ffmpeg";
import type { Binaries } from "../ffmpeg";
import { streamFullResFrames } from "../frames";
import type { PooledFrame } from "../frames";
import { createEngineLogger } from "../logger";
import type { MethodMap } from "../media";
import { MattingService } from "../refine/matting";
import { getInferenceManager, getMaskStore } from "../seg";
import { AlphaCache } from "./alpha-cache";
import { runRenderPipeline } from "./pipeline";
import type { RenderReport } from "./pipeline";

const log = createEngineLogger("render");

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
  startTimeSec?: number;
  timecode?: string | null;
  colorPrimaries?: string | null;
  colorTransfer?: string | null;
  colorMatrix?: string | null;
  refine: RefineSettings;
  background: BackgroundSource;
  maskSignature?: string;
  includeAudio: boolean;
  audioOffsetSec?: number;
}

const videoFormats = new Set<OutputFormat>(["prores4444", "prores4444xq", "matte-mov", "prores422hq", "h264", "h265", "webm"]);
const sequenceFormats = new Set<OutputFormat>(["png16", "tiff16", "exr16", "matte-seq"]);

function isSequence(format: OutputFormat): boolean {
  return sequenceFormats.has(format);
}

function createSourceFrameLoader(
  binaries: Binaries,
  options: RenderParams,
  signal: AbortSignal,
): { load: (frame: number) => Promise<Uint8Array | Uint16Array>; close: () => Promise<void> } {
  const wide = options.bitDepth > 8;
  const sampleCount = options.width * options.height * 3;
  const scratch8 = wide ? null : new Uint8Array(sampleCount);
  const scratch16 = wide ? new Uint16Array(sampleCount) : null;
  let iterator: AsyncGenerator<PooledFrame> | null = null;
  let current: PooledFrame | null = null;

  const ensureIterator = () => {
    if (!iterator) {
      iterator = streamFullResFrames({
        ffmpeg: binaries.ffmpeg,
        input: options.sourcePath,
        start: options.startFrame,
        end: options.endFrame,
        fps: options.fps,
        width: options.width,
        height: options.height,
        bitDepth: options.bitDepth,
        startTimeSec: options.startTimeSec ?? 0,
        signal,
      });
    }
    return iterator;
  };

  const load = async (targetFrame: number): Promise<Uint8Array | Uint16Array> => {
    const stream = ensureIterator();
    while (current === null || current.index < targetFrame) {
      if (current) {
        current.release();
        current = null;
      }
      const next = await stream.next();
      if (next.done || !next.value) {
        throw new AppError("E_IO", `source stream ended before frame ${targetFrame}`, true);
      }
      current = next.value;
    }
    if (current.index !== targetFrame) {
      throw new AppError("E_IO", `source stream misaligned: got ${current.index}, expected ${targetFrame}`, true);
    }
    const frame = current;
    current = null;
    try {
      if (wide && scratch16) {
        const view = new Uint16Array(frame.data.buffer, frame.data.byteOffset, sampleCount);
        scratch16.set(view);
        return scratch16;
      }
      scratch8!.set(frame.data.subarray(0, sampleCount));
      return scratch8!;
    } finally {
      frame.release();
    }
  };

  const close = async () => {
    if (current) {
      current.release();
      current = null;
    }
    if (iterator) {
      await iterator.return(undefined).catch(() => undefined);
      iterator = null;
    }
  };

  return { load, close };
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

    const loader = createSourceFrameLoader(bins, options, signal);
    let report: RenderReport;
    try {
      report = await runRenderPipeline({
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
        colorPrimaries: options.colorPrimaries ?? null,
        colorTransfer: options.colorTransfer ?? null,
        colorMatrix: options.colorMatrix ?? null,
        refine: options.refine,
        background: options.background,
        maskSignature: options.maskSignature,
        maskStore,
        matting,
        alphaCache,
        loadSourceRgb: loader.load,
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
    } finally {
      await loader.close();
    }

    if (report.framesOut !== total) {
      throw new AppError("E_ENCODER", `rendered ${report.framesOut} of ${total} frames`, false);
    }

    if (options.includeAudio && videoFormats.has(options.outputFormat)) {
      const trimSec = Math.max(0, (options.startTimeSec ?? 0) + options.startFrame / (options.fps.num / options.fps.den));
      try {
        await muxAudioIntoVideo(bins.ffmpeg, options.outputPath, options.sourcePath, options.outputPath, {
          audioStartOffsetSec: options.audioOffsetSec ?? 0,
          audioTrimSec: trimSec,
          preferPcmForMov: true,
          signal,
        });
      } catch (firstErr) {
        log.warn("pcm audio mux failed, retrying fallback codec", { reason: String(firstErr) });
        await muxAudioIntoVideo(bins.ffmpeg, options.outputPath, options.sourcePath, options.outputPath, {
          audioStartOffsetSec: options.audioOffsetSec ?? 0,
          audioTrimSec: trimSec,
          signal,
        }).catch((secondErr) => {
          log.warn("audio mux skipped", { reason: String(secondErr) });
        });
      }
    }

    if (options.outputFormat === "prores4444" || options.outputFormat === "prores4444xq" || options.outputFormat === "matte-mov") {
      await verifyProresOutput(bins, options.outputPath, {
        frameCount: total,
        width: options.width,
        height: options.height,
        timecode: options.timecode ?? null,
      });
    } else if (options.outputFormat === "webm") {
      await verifyWebmOutput(bins, options.outputPath, {
        frameCount: total,
        width: options.width,
        height: options.height,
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
