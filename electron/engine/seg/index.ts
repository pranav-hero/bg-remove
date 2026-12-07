import { app } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EngineInitConfig } from "../../../shared/engine-protocol";
import { AppError } from "../../../shared/app-error";
import { resolveBinaries } from "../ffmpeg";
import { streamFrames, streamFramesReverse } from "../frames";
import type { PooledFrame } from "../frames";
import { InferenceManager } from "../infer/manager";
import { MaskCacheStore } from "../masks/store";
import type { MethodMap } from "../media";
import { VideoTracker } from "../track/tracker";
import { trackBidirectional } from "../track/advanced";
import { EmbeddingService } from "./embeddings";
import { MaskDecoderService, applyBrushStrokes, computeMaskBbox, samplePositiveAnchorFromMask } from "./decoder";
import type { ResourceMode } from "../infer/types";
import { computeMaskRoi, upsampleMaskRoi } from "../refine/geometry";
import { MattingService } from "../refine/matting";
import type { RefineSettings } from "../../../shared/refine-params";
import type { BrushStroke, MaskCandidate } from "../../../shared/selection";

let sharedManager: InferenceManager | null = null;
let sharedEmbeddings: EmbeddingService | null = null;
let sharedDecoder: MaskDecoderService | null = null;
let sharedMaskStore: MaskCacheStore | null = null;
const trackControllers = new Map<string, AbortController>();

function modelsRoot(init: EngineInitConfig | null): string {
  if (init?.paths.modelsDir) return init.paths.modelsDir;
  const isPackaged = typeof app !== "undefined" && app?.isPackaged;
  if (isPackaged) return join(process.resourcesPath, "models");
  return join(process.cwd(), "resources", "models");
}

export function getInferenceManager(): InferenceManager {
  if (!sharedManager) {
    sharedManager = new InferenceManager();
  }
  return sharedManager;
}

export function getEmbeddingService(init: EngineInitConfig | null): EmbeddingService {
  if (!sharedEmbeddings) {
    sharedEmbeddings = new EmbeddingService(getInferenceManager(), modelsRoot(init), init?.resourceMode ?? "balanced");
  }
  return sharedEmbeddings;
}

export function getDecoderService(init: EngineInitConfig | null): MaskDecoderService {
  if (!sharedDecoder) {
    sharedDecoder = new MaskDecoderService(getInferenceManager(), getEmbeddingService(init), modelsRoot(init), init?.resourceMode ?? "balanced");
  }
  return sharedDecoder;
}

export function getMaskStore(init: EngineInitConfig | null): MaskCacheStore {
  if (!sharedMaskStore) {
    const dir = init ? join(init.paths.cache, "masks") : join(process.cwd(), ".cache-masks");
    sharedMaskStore = new MaskCacheStore(dir, 128);
  }
  return sharedMaskStore;
}

export function applyResourceMode(mode: ResourceMode): void {
  sharedEmbeddings?.setResourceMode(mode);
  sharedDecoder = null;
}

function createProxyStreamLoader(options: {
  ffmpeg: string;
  proxyPath: string;
  fpsNum: number;
  fpsDen: number;
  sourceWidth: number;
  sourceHeight: number;
  readFallback: (frame: number) => Promise<Uint8Array>;
  signal: AbortSignal;
}) {
  let iterator: AsyncGenerator<PooledFrame> | null = null;
  let currentDir: 1 | -1 | 0 = 0;
  let lastRequested = -1;
  const maxBytes = 512 * 512 * 3;
  let activeBounds = { start: 0, end: 0 };

  const close = async () => {
    if (iterator) {
      await iterator.return(undefined).catch(() => undefined);
      iterator = null;
    }
    currentDir = 0;
  };

  const configureRange = async (start: number, end: number) => {
    await close();
    const min = Math.min(start, end);
    const max = Math.max(start, end);
    activeBounds = { start: min, end: max };
    currentDir = end >= start ? 1 : -1;
    lastRequested = -1;
    iterator =
      currentDir === 1
        ? streamFrames({
            ffmpeg: options.ffmpeg,
            input: options.proxyPath,
            start: min,
            end: max,
            fps: { num: options.fpsNum, den: options.fpsDen },
            modelSize: 512,
            sourceWidth: options.sourceWidth,
            sourceHeight: options.sourceHeight,
            signal: options.signal,
          })
        : streamFramesReverse({
            ffmpeg: options.ffmpeg,
            input: options.proxyPath,
            start: min,
            end: max,
            fps: { num: options.fpsNum, den: options.fpsDen },
            modelSize: 512,
            sourceWidth: options.sourceWidth,
            sourceHeight: options.sourceHeight,
            signal: options.signal,
          });
  };

  const load = async (frame: number): Promise<Uint8Array> => {
    if (
      !iterator ||
      frame < activeBounds.start ||
      frame > activeBounds.end ||
      (lastRequested !== -1 &&
        ((currentDir === 1 && frame <= lastRequested) || (currentDir === -1 && frame >= lastRequested)))
    ) {
      return options.readFallback(frame);
    }
    while (true) {
      const next = await iterator.next();
      if (next.done || !next.value) {
        await close();
        return options.readFallback(frame);
      }
      const item = next.value;
      if (item.index === frame) {
        lastRequested = frame;
        const copy = Buffer.allocUnsafe(maxBytes);
        item.data.copy(copy, 0, 0, maxBytes);
        item.release();
        return copy;
      }
      const past = currentDir === 1 ? item.index > frame : item.index < frame;
      item.release();
      if (past) {
        await close();
        return options.readFallback(frame);
      }
    }
  };

  return { configureRange, load, close };
}

export function registerSegMethods(methods: MethodMap, getInit: () => EngineInitConfig | null): void {
  methods.set("seg:prepareFrame", async (params, signal) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const { clipId, proxyPath, frame, fpsNum, fpsDen, sourceWidth, sourceHeight, modelId } = params as {
      clipId: string;
      proxyPath: string;
      frame: number;
      fpsNum: number;
      fpsDen: number;
      sourceWidth: number;
      sourceHeight: number;
      modelId?: string;
    };
    const readFrame = methods.get("media:frame");
    if (!readFrame) throw new AppError("E_ENGINE", "media:frame handler missing");
    const service = getEmbeddingService(init);
    const result = await service.prepareFrame(
      clipId,
      frame,
      async () => {
        const frameData = (await readFrame(
          { input: proxyPath, frame, fpsNum, fpsDen, modelSize: 512, sourceWidth, sourceHeight },
          signal,
        )) as { data: Buffer };
        return frameData.data;
      },
      { modelId, priority: "interactive" },
    );
    return { clipId, frame, encodeMs: result.encodeMs, cached: result.cached };
  });

  methods.set("seg:release", async (params) => {
    const { clipId } = params as { clipId: string };
    sharedEmbeddings?.releaseClip(clipId);
    return { released: true };
  });

  methods.set("seg:decode", async (params) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const { clipId, objectId, frame, points, box, strokes, sourceWidth, sourceHeight, modelId, promptHash } = params as {
      clipId: string;
      objectId?: string;
      frame: number;
      points: Array<{ x: number; y: number; label: 0 | 1 }>;
      box?: { x1: number; y1: number; x2: number; y2: number } | null;
      strokes?: BrushStroke[];
      sourceWidth: number;
      sourceHeight: number;
      modelId?: string;
      promptHash?: string;
    };
    const resolvedModelId = modelId ?? "sam2.1-tiny-video";
    const emb = getEmbeddingService(init).cache.get(clipId, frame, resolvedModelId);
    if (!emb) throw new AppError("E_NOT_FOUND", "frame embedding not ready", true);
    let decodePoints = points;
    if (decodePoints.length > 0 && !decodePoints.some((pt) => pt.label === 1) && !box && objectId) {
      const existing = getMaskStore(init).read(clipId, objectId, frame);
      if (existing) {
        const anchor = samplePositiveAnchorFromMask(
          existing.mask,
          existing.width,
          existing.height,
          sourceWidth,
          sourceHeight,
          decodePoints,
        );
        if (anchor) decodePoints = [anchor, ...decodePoints];
      }
    }
    const decoded = await getDecoderService(init).decodeFromEmbeddings(emb, {
      points: decodePoints,
      box,
      strokes,
      sourceWidth,
      sourceHeight,
    });
    const best = decoded.candidates[decoded.bestIndex];
    if (objectId && best) {
      getMaskStore(init).write(clipId, objectId, {
        frame,
        width: best.width,
        height: best.height,
        bbox: best.bbox,
        score: best.score,
        state: "prompted",
        modelId: resolvedModelId,
        promptHash: promptHash ?? "interactive",
        mask: best.mask,
        brushStrokes: strokes,
        sourceWidth,
        sourceHeight,
      });
    }
    return {
      candidates: decoded.candidates,
      bestIndex: decoded.bestIndex,
      decodeMs: decoded.decodeMs,
    };
  });

  methods.set("seg:brush", async (params) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const { clipId, objectId, frame, strokes, baseMask, sourceWidth, sourceHeight, promptHash } = params as {
      clipId: string;
      objectId: string;
      frame: number;
      strokes: BrushStroke[];
      baseMask?: MaskCandidate | null;
      sourceWidth: number;
      sourceHeight: number;
      promptHash?: string;
    };
    const store = getMaskStore(init);
    const existing = store.read(clipId, objectId, frame);
    const width = existing?.width ?? baseMask?.width ?? 512;
    const height = existing?.height ?? baseMask?.height ?? 512;
    const mask = existing
      ? new Uint8Array(existing.mask)
      : baseMask
        ? new Uint8Array(baseMask.mask)
        : new Uint8Array(width * height);
    applyBrushStrokes(mask, width, height, strokes, sourceWidth, sourceHeight, 512);
    const bbox = computeMaskBbox(mask, width, height);
    const candidate: MaskCandidate = { mask, width, height, score: existing?.score ?? baseMask?.score ?? 1, bbox };
    store.write(clipId, objectId, {
      frame,
      width,
      height,
      bbox,
      score: candidate.score,
      state: "prompted",
      modelId: existing?.modelId ?? "sam2.1-tiny-video",
      promptHash: promptHash ?? existing?.promptHash ?? "brush",
      mask,
      brushStrokes: strokes,
      sourceWidth,
      sourceHeight,
    });
    return { candidate };
  });

  methods.set("seg:hover", async (params) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const payload = params as {
      clipId: string;
      frame: number;
      x: number;
      y: number;
      sourceWidth: number;
      sourceHeight: number;
      modelId?: string;
    };
    const decoded = await getDecoderService(init).decodeHover(payload);
    if (!decoded) return { skipped: true };
    return {
      skipped: false,
      candidate: decoded.candidates[decoded.bestIndex],
      decodeMs: decoded.decodeMs,
    };
  });

  methods.set("masks:read", async (params) => {
    const init = getInit();
    const { clipId, objectId, frame } = params as { clipId: string; objectId: string; frame: number };
    const rec = getMaskStore(init).read(clipId, objectId, frame);
    if (!rec) return { found: false };
    return {
      found: true,
      candidate: { mask: rec.mask, width: rec.width, height: rec.height, score: rec.score, bbox: rec.bbox },
      state: rec.state,
    };
  });

  methods.set("masks:write", async (params) => {
    const init = getInit();
    const { clipId, objectId, frame, candidate, state, sourceWidth, sourceHeight, promptHash } = params as {
      clipId: string;
      objectId: string;
      frame: number;
      candidate: MaskCandidate;
      state?: "prompted" | "tracked" | "stale";
      sourceWidth?: number;
      sourceHeight?: number;
      promptHash?: string;
    };
    getMaskStore(init).write(clipId, objectId, {
      frame,
      width: candidate.width,
      height: candidate.height,
      bbox: candidate.bbox,
      score: candidate.score,
      state: state ?? "prompted",
      modelId: "sam2.1-tiny-video",
      promptHash: promptHash ?? "manual",
      mask: new Uint8Array(candidate.mask),
      sourceWidth,
      sourceHeight,
    });
    return { written: true };
  });

  methods.set("masks:invalidate", async (params) => {
    const init = getInit();
    const { clipId, objectId, fromFrame, toFrame } = params as {
      clipId: string;
      objectId: string;
      fromFrame: number;
      toFrame: number;
    };
    return { invalidated: getMaskStore(init).invalidate(clipId, objectId, fromFrame, toFrame) };
  });

  methods.set("masks:coverage", async (params) => {
    const init = getInit();
    const { clipId, objectId } = params as { clipId: string; objectId: string };
    return { coverage: getMaskStore(init).coverage(clipId, objectId) };
  });

  methods.set("track:run", async (params, signal, requestId) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const {
      clipId,
      objectId,
      proxyPath,
      fpsNum,
      fpsDen,
      sourceWidth,
      sourceHeight,
      direction,
      anchorFrame,
      minFrame,
      maxFrame,
      promptHash,
      promptsByFrame,
    } = params as {
      clipId: string;
      objectId: string;
      proxyPath: string;
      fpsNum: number;
      fpsDen: number;
      sourceWidth: number;
      sourceHeight: number;
      direction: "forward" | "backward" | "both";
      anchorFrame: number;
      minFrame: number;
      maxFrame: number;
      promptHash: string;
      promptsByFrame: Array<[number, { points: Array<{ x: number; y: number; label: 0 | 1 }>; box?: { x1: number; y1: number; x2: number; y2: number } | null; strokes: Array<{ mode: "add" | "erase"; radiusPx: number; points: Array<{ x: number; y: number }> }> }]>;
    };
    const readFrame = methods.get("media:frame");
    if (!readFrame) throw new AppError("E_ENGINE", "media:frame handler missing");
    const controller = new AbortController();
    trackControllers.set(`${clipId}:${objectId}`, controller);
    signal.addEventListener("abort", () => controller.abort(), { once: true });

    const tracker = new VideoTracker(
      getInferenceManager(),
      getEmbeddingService(init),
      getDecoderService(init),
      getMaskStore(init),
      modelsRoot(init),
      init.resourceMode,
    );
    const map = new Map(promptsByFrame);
    const bins = resolveBinaries(init.paths.binDir);
    const readFallback = async (f: number) => {
      const frameData = (await readFrame(
        { input: proxyPath, frame: f, fpsNum, fpsDen, modelSize: 512, sourceWidth, sourceHeight },
        controller.signal,
      )) as { data: Buffer };
      return frameData.data;
    };
    const streamLoader = createProxyStreamLoader({
      ffmpeg: bins.ffmpeg,
      proxyPath,
      fpsNum,
      fpsDen,
      sourceWidth,
      sourceHeight,
      readFallback,
      signal: controller.signal,
    });
    const emitProgress = (progress: { frame: number; completed: number; total: number; fps: number; etaSec: number; inferenceIdlePct: number }) => {
      process.parentPort?.postMessage({ kind: "event", method: "progress", params: { id: objectId, requestId, ...progress } });
    };
    const loadRgb = async (f: number) => {
      if (direction === "both" && f === anchorFrame - 1) {
        await streamLoader.configureRange(anchorFrame - 1, minFrame);
      }
      return streamLoader.load(f);
    };
    try {
      if (direction === "both") {
        await streamLoader.configureRange(anchorFrame, maxFrame);
        const res = await trackBidirectional(tracker, {
          clipId,
          objectId,
          promptHash,
          anchorFrame,
          minFrame,
          maxFrame,
          sourceWidth,
          sourceHeight,
          promptsByFrame: map,
          loadRgb,
          onProgress: emitProgress,
          signal: controller.signal,
        });
        return { frames: res.forwardFrames + res.backwardFrames };
      }
      const endFrame = direction === "forward" ? maxFrame : minFrame;
      await streamLoader.configureRange(anchorFrame, endFrame);
      return await tracker.trackRange({
        clipId,
        objectId,
        promptHash,
        startFrame: anchorFrame,
        endFrame,
        sourceWidth,
        sourceHeight,
        promptsByFrame: map,
        loadRgb: streamLoader.load,
        onProgress: emitProgress,
        signal: controller.signal,
      });
    } finally {
      await streamLoader.close();
      trackControllers.delete(`${clipId}:${objectId}`);
    }
  });

  methods.set("track:cancel", async (params) => {
    const { clipId, objectId } = params as { clipId: string; objectId: string };
    trackControllers.get(`${clipId}:${objectId}`)?.abort();
    return { canceled: true };
  });

  methods.set("refine:previewFrame", async (params, signal) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const { clipId, objectId, objectIds, frame, proxyPath, fpsNum, fpsDen, sourceWidth, sourceHeight, refine } = params as {
      clipId: string;
      objectId?: string;
      objectIds?: string[];
      frame: number;
      proxyPath?: string;
      fpsNum?: number;
      fpsDen?: number;
      sourceWidth?: number;
      sourceHeight?: number;
      refine: RefineSettings;
    };
    const ids = objectIds && objectIds.length > 0 ? objectIds : objectId ? [objectId] : [];
    const store = getMaskStore(init);
    const records = ids.map((id) => store.read(clipId, id, frame)).filter((rec): rec is NonNullable<typeof rec> => Boolean(rec));
    if (records.length === 0) return { skipped: true };
    const srcW = sourceWidth ?? records[0]!.sourceWidth ?? 1920;
    const srcH = sourceHeight ?? records[0]!.sourceHeight ?? 1080;
    const previewSize = Math.min(960, Math.max(srcW, srcH));
    const scale = Math.min(1, previewSize / Math.max(srcW, srcH));
    const pW = Math.max(1, Math.round(srcW * scale));
    const pH = Math.max(1, Math.round(srcH * scale));
    const resolvedProxy = proxyPath && existsSync(proxyPath) ? proxyPath : join(init.paths.cache, "proxies", `${clipId}.mp4`);
    let rgb = new Uint8Array(pW * pH * 3);
    const readFrame = methods.get("media:frame");
    if (existsSync(resolvedProxy) && fpsNum && fpsDen && readFrame) {
      try {
        const frameData = (await readFrame(
          { input: resolvedProxy, frame, fpsNum, fpsDen, modelSize: Math.max(pW, pH), sourceWidth: srcW, sourceHeight: srcH },
          signal,
        )) as { data: Buffer };
        const side = Math.max(pW, pH);
        const offX = Math.floor((side - pW) / 2);
        const offY = Math.floor((side - pH) / 2);
        for (let y = 0; y < pH; y += 1) {
          const srcOff = ((offY + y) * side + offX) * 3;
          rgb.set(frameData.data.subarray(srcOff, srcOff + pW * 3), y * pW * 3);
        }
      } catch {
        rgb = new Uint8Array(pW * pH * 3);
      }
    }
    const matting = new MattingService(getInferenceManager(), modelsRoot(init), init.resourceMode);
    const fullAlpha = new Float32Array(pW * pH);
    let minX = pW;
    let minY = pH;
    let maxX = -1;
    let maxY = -1;
    for (const rec of records) {
      const roi = computeMaskRoi(rec.bbox, rec.width, rec.height, pW, pH, 32);
      if (roi.width <= 0 || roi.height <= 0) continue;
      const hi = upsampleMaskRoi(rec.mask, rec.width, rec.height, pW, pH, roi, { hairDetail: refine.hairDetail });
      const matted = await matting.refineRoi(rgb, pW, pH, hi, {
        ...refine,
        tier: refine.tier === "best" ? "balanced" : refine.tier,
      });
      for (let ry = 0; ry < roi.height; ry += 1) {
        const dstOff = (roi.y + ry) * pW + roi.x;
        const srcOff = ry * roi.width;
        for (let rx = 0; rx < roi.width; rx += 1) {
          const a = matted.alpha[srcOff + rx]!;
          if (a > fullAlpha[dstOff + rx]!) fullAlpha[dstOff + rx] = a;
          if (a > 0.004) {
            const gx = roi.x + rx;
            const gy = roi.y + ry;
            if (gx < minX) minX = gx;
            if (gy < minY) minY = gy;
            if (gx > maxX) maxX = gx;
            if (gy > maxY) maxY = gy;
          }
        }
      }
    }
    if (maxX < minX || maxY < minY) {
      return { skipped: false, roi: { x: 0, y: 0, width: pW, height: pH }, alpha: fullAlpha, spaceWidth: pW, spaceHeight: pH };
    }
    const rW = maxX - minX + 1;
    const rH = maxY - minY + 1;
    const cropped = new Float32Array(rW * rH);
    for (let y = 0; y < rH; y += 1) {
      const srcOff = (minY + y) * pW + minX;
      cropped.set(fullAlpha.subarray(srcOff, srcOff + rW), y * rW);
    }
    return {
      skipped: false,
      roi: { x: minX, y: minY, width: rW, height: rH },
      alpha: cropped,
      spaceWidth: pW,
      spaceHeight: pH,
    };
  });
}
