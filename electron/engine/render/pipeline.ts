import { basename } from "node:path";
import { AppError } from "../../../shared/app-error";
import type { BackgroundSource } from "../../../shared/background";
import type { Rational } from "../../../shared/clip";
import type { OutputFormat } from "../../../shared/output-naming";
import type { RefineSettings } from "../../../shared/refine-params";
import type { MaskCacheStore } from "../masks/store";
import { compositeStraightAlpha, makeSolidBackgroundRgb, packStraightRgbaBuffer } from "../refine/compositor";
import { decontaminateRoi } from "../refine/decontaminate";
import { computeMaskRoi, upsampleMaskRoi } from "../refine/geometry";
import type { MattingService } from "../refine/matting";
import { TemporalStabilizer } from "../refine/stabilizer";
import { createProresSession } from "../encode-prores";
import { createCompositeSession, createMatteVideoSession, createSequenceSession } from "../encode-formats";
import { createWebmSession } from "../encode-webm";
import type { Capabilities } from "../ffmpeg";
import { hashRefineParams } from "./alpha-cache";
import type { AlphaCache } from "./alpha-cache";

export interface RenderGovernor {
  beforeFrame?: (frame: number) => Promise<void>;
}

export interface RenderJobRequest {
  ffmpeg: string;
  capabilities: Capabilities;
  clipId: string;
  objectIds: string[];
  outputFormat: OutputFormat;
  outputPath: string;
  width: number;
  height: number;
  fps: Rational;
  startFrame: number;
  endFrame: number;
  bitDepth: number;
  timecode?: string | null;
  colorPrimaries?: string | null;
  colorTransfer?: string | null;
  colorMatrix?: string | null;
  refine: RefineSettings;
  background: BackgroundSource;
  maskSignature?: string;
  maskStore: MaskCacheStore;
  matting: MattingService;
  alphaCache?: AlphaCache;
  loadSourceRgb: (frame: number) => Promise<Uint8Array | Uint16Array>;
  governor?: RenderGovernor;
  onProgress?: (info: { frame: number; completed: number; total: number }) => void;
  signal?: AbortSignal;
}

export interface RenderReport {
  framesOut: number;
  stageMs: { decode: number; refine: number; composite: number; encode: number };
  cacheHits: number;
}

export async function renderSingleFrame(options: {
  ffmpeg: string;
  clipId: string;
  objectIds: string[];
  frame: number;
  width: number;
  height: number;
  fps: Rational;
  bitDepth: number;
  refine: RefineSettings;
  background: BackgroundSource;
  maskStore: MaskCacheStore;
  matting: MattingService;

  sourceRgb: Uint8Array | Uint16Array;
  skipColor?: boolean;
}): Promise<{ fullAlpha: Float32Array; rgbaOrRgb: Uint8Array | Uint16Array; trimapFull: Uint8Array }> {
  const len = options.width * options.height;
  const fullAlpha = new Float32Array(len);
  const trimapFull = new Uint8Array(len);
  const rgb8 =
    options.sourceRgb instanceof Uint8Array
      ? options.sourceRgb
      : Uint8Array.from(options.sourceRgb, (v) => Math.min(255, v >> 8));

  for (const objectId of options.objectIds) {
    const rec = options.maskStore.read(options.clipId, objectId, options.frame);
    if (!rec) continue;
    const roi = computeMaskRoi(rec.bbox, rec.width, rec.height, options.width, options.height, 48);
    if (roi.width <= 0 || roi.height <= 0) continue;
    const hi = upsampleMaskRoi(rec.mask, rec.width, rec.height, options.width, options.height, roi, {
      hairDetail: options.refine.hairDetail,
    });
    const matted = await options.matting.refineRoi(rgb8, options.width, options.height, hi, options.refine);
    for (let ry = 0; ry < roi.height; ry += 1) {
      const dstOff = (roi.y + ry) * options.width + roi.x;
      const srcOff = ry * roi.width;
      for (let rx = 0; rx < roi.width; rx += 1) {
        const a = matted.alpha[srcOff + rx]!;
        if (Number.isNaN(a)) throw new AppError("E_ENCODER", `NaN alpha at frame ${options.frame}`, false);
        if (a > fullAlpha[dstOff + rx]!) fullAlpha[dstOff + rx] = a;
        if (hi.trimap[srcOff + rx]! > trimapFull[dstOff + rx]!) trimapFull[dstOff + rx] = hi.trimap[srcOff + rx]!;
      }
    }
  }

  if (options.skipColor) {
    return { fullAlpha, rgbaOrRgb: options.sourceRgb, trimapFull };
  }

  let cleanRgb = options.sourceRgb;
  if (options.refine.decontaminate) {
    cleanRgb = decontaminateRoi(options.sourceRgb, fullAlpha, options.width, options.height, {
      strength: options.refine.decontaminateStrength,
      bitDepth: options.bitDepth,
    });
  }

  const bgRgb =
    options.background.kind === "solid"
      ? makeSolidBackgroundRgb(options.background.hex, options.width, options.height, options.bitDepth)
      : null;
  const rgbaOrRgb = bgRgb
    ? compositeStraightAlpha(cleanRgb, fullAlpha, bgRgb, options.width, options.height, options.bitDepth)
    : cleanRgb;

  return { fullAlpha, rgbaOrRgb, trimapFull };
}

export async function runRenderPipeline(req: RenderJobRequest): Promise<RenderReport> {
  const total = Math.max(1, req.endFrame - req.startFrame + 1);
  const stabilizer = new TemporalStabilizer();
  const cacheKey = `${req.clipId}/${hashRefineParams({ objectIds: req.objectIds, refine: req.refine, maskSignature: req.maskSignature ?? "" })}`;
  const stageMs = { decode: 0, refine: 0, composite: 0, encode: 0 };
  let cacheHits = 0;

  const isSeq = req.outputFormat === "png16" || req.outputFormat === "tiff16" || req.outputFormat === "exr16" || req.outputFormat === "matte-seq";
  const seqFormat = req.outputFormat === "matte-seq" ? "matte-png16" : (req.outputFormat as "png16" | "tiff16" | "exr16");
  const compositeFormat = req.outputFormat === "prores422hq" || req.outputFormat === "h264" || req.outputFormat === "h265";
  const background = compositeFormat
    ? req.background.kind === "transparent"
      ? ({ kind: "solid", hex: "#000000" } as const)
      : req.background
    : ({ kind: "transparent" } as const);

  const session =
    req.outputFormat === "prores4444" || req.outputFormat === "prores4444xq"
      ? await createProresSession({
          ffmpeg: req.ffmpeg,
          outputPath: req.outputPath,
          width: req.width,
          height: req.height,
          fps: req.fps,
          frameCount: total,
          bitDepth: req.bitDepth,
          profile: req.outputFormat === "prores4444xq" ? "4444xq" : "4444",
          timecode: req.timecode,
          colorPrimaries: req.colorPrimaries,
          colorTransfer: req.colorTransfer,
          colorMatrix: req.colorMatrix,
          signal: req.signal,
        })
      : isSeq
        ? await createSequenceSession({
            ffmpeg: req.ffmpeg,
            capabilities: req.capabilities,
            outputDir: req.outputPath,
            prefix: basename(req.outputPath),
            format: seqFormat,
            width: req.width,
            height: req.height,
            fps: req.fps,
            frameCount: total,
            signal: req.signal,
          })
        : req.outputFormat === "matte-mov"
          ? await createMatteVideoSession({
              ffmpeg: req.ffmpeg,
              outputPath: req.outputPath,
              width: req.width,
              height: req.height,
              fps: req.fps,
              frameCount: total,
              bitDepth: req.bitDepth,
              timecode: req.timecode,
              signal: req.signal,
            })
          : req.outputFormat === "webm"
            ? await createWebmSession({
                ffmpeg: req.ffmpeg,
                outputPath: req.outputPath,
                preset: req.refine.tier,
                width: req.width,
                height: req.height,
                fps: req.fps,
                frameCount: total,
                bitDepth: req.bitDepth,
                signal: req.signal,
              })
            : await createCompositeSession({
                ffmpeg: req.ffmpeg,
                capabilities: req.capabilities,
                outputPath: req.outputPath,
                format: req.outputFormat as "prores422hq" | "h264" | "h265",
                preset: req.refine.tier,
                width: req.width,
                height: req.height,
                fps: req.fps,
                frameCount: total,
                bitDepth: req.bitDepth,
                timecode: req.timecode,
                colorPrimaries: req.colorPrimaries,
                colorTransfer: req.colorTransfer,
                colorMatrix: req.colorMatrix,
                signal: req.signal,
              });

  let framesOut = 0;
  const isMatte = req.outputFormat === "matte-seq" || req.outputFormat === "matte-mov";
  const outBitDepth = isSeq ? 16 : req.bitDepth;
  const matteUse16 = req.outputFormat === "matte-seq" || req.bitDepth > 8;
  const frameOutBytes = isMatte
    ? req.width * req.height * (matteUse16 ? 2 : 1)
    : req.width * req.height * (outBitDepth > 8 ? 8 : 4);
  const pingPong = [Buffer.allocUnsafe(frameOutBytes), Buffer.allocUnsafe(frameOutBytes)];
  try {
    for (let idx = 0; idx < total; idx += 1) {
      if (req.signal?.aborted) throw new AppError("E_CANCELED", "render canceled", false);
      const frame = req.startFrame + idx;
      await req.governor?.beforeFrame?.(frame);

      const cached = req.alphaCache?.read(cacheKey, frame) ?? null;
      let sourceRgb: Uint8Array | Uint16Array | null = null;
      if (!cached || !isMatte) {
        const td0 = performance.now();
        sourceRgb = await req.loadSourceRgb(frame);
        stageMs.decode += performance.now() - td0;
      }

      const tr0 = performance.now();
      let alpha: Float32Array;

      if (cached) {
        alpha = cached;
        cacheHits += 1;
      } else {
        const single = await renderSingleFrame({
          ffmpeg: req.ffmpeg,
          clipId: req.clipId,
          objectIds: req.objectIds,
          frame,
          width: req.width,
          height: req.height,
          fps: req.fps,
          bitDepth: req.bitDepth,
          refine: req.refine,
          background: { kind: "transparent" },
          maskStore: req.maskStore,
          matting: req.matting,
          sourceRgb: sourceRgb!,
          skipColor: true,
        });
        alpha = single.fullAlpha;
        if (req.refine.stabilize) {
          alpha = stabilizer.step(frame, alpha, single.trimapFull, sourceRgb!, req.width, req.height, {
            strength: req.refine.stabilizeStrength,
            bitDepth: req.bitDepth,
          });
        }
        req.alphaCache?.write(cacheKey, frame, alpha);
      }
      stageMs.refine += performance.now() - tr0;

      const tc0 = performance.now();
      const slot = pingPong[idx & 1]!;
      let outBuf: Buffer;
      if (isMatte) {
        outBuf = slot;
        for (let i = 0; i < alpha.length; i += 1) {
          if (matteUse16) outBuf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(alpha[i]! * 65535))), i * 2);
          else outBuf[i] = Math.max(0, Math.min(255, Math.round(alpha[i]! * 255)));
        }
      } else {
        let cleanRgb = sourceRgb!;
        const transparent = background.kind === "transparent";
        if (req.refine.decontaminate || transparent) {
          cleanRgb = decontaminateRoi(sourceRgb!, alpha, req.width, req.height, {
            strength: req.refine.decontaminate ? req.refine.decontaminateStrength : 0,
            bitDepth: req.bitDepth,
            zeroFarBackground: transparent,
          });
        }
        const bgRgb = background.kind === "solid" ? makeSolidBackgroundRgb(background.hex, req.width, req.height, req.bitDepth) : null;
        const finalRgb = bgRgb ? compositeStraightAlpha(cleanRgb, alpha, bgRgb, req.width, req.height, req.bitDepth) : cleanRgb;
        outBuf = packStraightRgbaBuffer(finalRgb, alpha, req.width, req.height, outBitDepth, slot);
      }
      stageMs.composite += performance.now() - tc0;

      const te0 = performance.now();
      await session.writeFrame(outBuf);
      stageMs.encode += performance.now() - te0;
      framesOut += 1;
      req.onProgress?.({ frame, completed: framesOut, total });
    }
    await session.finish();
  } catch (error) {
    await session.abort().catch(() => undefined);
    throw error;
  }

  return { framesOut, stageMs, cacheHits };
}
