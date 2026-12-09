import { join } from "node:path";
import type { EngineInitConfig } from "../../../shared/engine-protocol";
import { AppError } from "../../../shared/app-error";
import type { BrushStroke, MaskCandidate, PromptPoint } from "../../../shared/selection";
import type { MethodMap } from "../media";
import { autoDetectSubjectMask } from "./auto-detect";
import { applyBrushStrokes, computeMaskBbox, samplePositiveAnchorsFromMask } from "./decoder";
import { registerMaskMethods } from "./masks-rpc";
import {
  applyResourceMode,
  getDecoderService,
  getEmbeddingService,
  getInferenceManager,
  getMaskStore,
  releaseClipEmbeddings,
  warmDecoderOnce,
} from "./state";
import { registerTrackMethods } from "./track-rpc";

export { applyResourceMode, getDecoderService, getEmbeddingService, getInferenceManager, getMaskStore };

export function registerSegMethods(methods: MethodMap, getInit: () => EngineInitConfig | null): void {
  methods.set("seg:prepareFrame", async (params, signal) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const { clipId, proxyPath, frame, fpsNum, fpsDen, sourceWidth, sourceHeight, modelId, priority } = params as {
      clipId: string;
      proxyPath?: string;
      frame: number;
      fpsNum: number;
      fpsDen: number;
      sourceWidth: number;
      sourceHeight: number;
      modelId?: string;
      priority?: "interactive" | "user";
    };
    const resolvedProxy = proxyPath ?? join(init.paths.cache, "proxies", `${clipId}.mp4`);
    const readFrame = methods.get("media:frame");
    if (!readFrame) throw new AppError("E_ENGINE", "media:frame handler missing");
    const service = getEmbeddingService(init);
    try {
      const result = await service.prepareFrame(
        clipId,
        frame,
        async () => {
          const frameData = (await readFrame(
            { input: resolvedProxy, frame, fpsNum, fpsDen, modelSize: 512, sourceWidth, sourceHeight },
            signal,
          )) as { data: Buffer };
          return frameData.data;
        },
        { modelId, priority: priority ?? "interactive" },
      );
      warmDecoderOnce(init, (decoder) =>
        decoder.decodeFromEmbeddings(result.embeddings, {
          points: [{ x: sourceWidth / 2, y: sourceHeight / 2, label: 1 }],
          sourceWidth,
          sourceHeight,
        }),
      );
      return { clipId, frame, encodeMs: result.encodeMs, cached: result.cached, skipped: false };
    } catch (error) {
      if (error instanceof AppError && error.code === "E_CANCELED") {
        return { clipId, frame, encodeMs: 0, cached: false, skipped: true };
      }
      throw error;
    }
  });

  methods.set("seg:release", async (params) => {
    const { clipId } = params as { clipId: string };
    releaseClipEmbeddings(clipId);
    return { released: true };
  });

  methods.set("seg:decode", async (params, signal) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const {
      clipId,
      objectId,
      frame,
      points,
      box,
      strokes,
      sourceWidth,
      sourceHeight,
      modelId,
      promptHash,
      proxyPath,
      fpsNum,
      fpsDen,
      seedFromExisting,
    } = params as {
      clipId: string;
      objectId?: string;
      frame: number;
      points: PromptPoint[];
      box?: { x1: number; y1: number; x2: number; y2: number } | null;
      strokes?: BrushStroke[];
      sourceWidth: number;
      sourceHeight: number;
      modelId?: string;
      promptHash?: string;
      proxyPath?: string;
      fpsNum?: number;
      fpsDen?: number;
      seedFromExisting?: boolean;
    };
    const resolvedModelId = modelId ?? "sam2.1-tiny-video";
    const embService = getEmbeddingService(init);
    let emb = embService.cache.get(clipId, frame, resolvedModelId);
    const resolvedProxy = proxyPath ?? join(init.paths.cache, "proxies", `${clipId}.mp4`);
    if (!emb && fpsNum && fpsDen) {
      const readFrame = methods.get("media:frame");
      if (readFrame) {
        const res = await embService.prepareFrame(
          clipId,
          frame,
          async () => {
            const frameData = (await readFrame(
              { input: resolvedProxy, frame, fpsNum, fpsDen, modelSize: 512, sourceWidth, sourceHeight },
              signal,
            )) as { data: Buffer };
            return frameData.data;
          },
          { modelId: resolvedModelId, priority: "user" },
        );
        emb = res.embeddings;
      }
    }
    if (!emb) throw new AppError("E_NOT_FOUND", "frame embedding not ready", true);
    let decodePoints = points;
    let seededPoints: PromptPoint[] = [];
    const needsSeed =
      decodePoints.length > 0 && !box && objectId && (seedFromExisting || !decodePoints.some((pt) => pt.label === 1));
    if (needsSeed) {
      const existing = getMaskStore(init).read(clipId, objectId, frame);
      if (existing && existing.state !== "stale") {
        seededPoints = samplePositiveAnchorsFromMask(
          existing.mask,
          existing.width,
          existing.height,
          sourceWidth,
          sourceHeight,
          decodePoints,
          6,
        );
        if (seededPoints.length > 0) decodePoints = [...seededPoints, ...decodePoints];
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
      seededPoints,
      decodeMs: decoded.decodeMs,
    };
  });

  methods.set("seg:autoDetect", async (params, signal) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const { clipId, objectId, frame, proxyPath, fpsNum, fpsDen, sourceWidth, sourceHeight, promptHash } = params as {
      clipId: string;
      objectId?: string;
      frame: number;
      proxyPath?: string;
      fpsNum: number;
      fpsDen: number;
      sourceWidth: number;
      sourceHeight: number;
      promptHash?: string;
    };
    const resolvedProxy = proxyPath ?? join(init.paths.cache, "proxies", `${clipId}.mp4`);
    const readFrame = methods.get("media:frame");
    if (!readFrame) throw new AppError("E_ENGINE", "media:frame handler missing");
    const t0 = performance.now();
    let capturedRgb: Uint8Array | undefined;
    const loadFrameRgb = async () => {
      const frameData = (await readFrame(
        { input: resolvedProxy, frame, fpsNum, fpsDen, modelSize: 512, sourceWidth, sourceHeight },
        signal,
      )) as { data: Buffer };
      capturedRgb = frameData.data;
      return frameData.data;
    };
    const embRes = await getEmbeddingService(init).prepareFrame(clipId, frame, loadFrameRgb, {
      modelId: "sam2.1-tiny-video",
      priority: "user",
    });
    if (!capturedRgb) capturedRgb = await loadFrameRgb().catch(() => undefined);
    const { candidate, points } = await autoDetectSubjectMask({
      decoder: getDecoderService(init),
      embeddings: embRes.embeddings,
      sourceWidth,
      sourceHeight,
      rgb: capturedRgb,
    });
    if (objectId) {
      getMaskStore(init).write(clipId, objectId, {
        frame,
        width: candidate.width,
        height: candidate.height,
        bbox: candidate.bbox,
        score: candidate.score,
        state: "prompted",
        modelId: "sam2.1-tiny-video",
        promptHash: promptHash ?? "auto-detect",
        mask: candidate.mask,
        sourceWidth,
        sourceHeight,
      });
    }
    return { candidate, points, decodeMs: performance.now() - t0 };
  });

  methods.set("seg:brush", async (params) => {
    const init = getInit();
    if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
    const { clipId, objectId, frame, strokes, newStroke, baseMask, sourceWidth, sourceHeight, promptHash } = params as {
      clipId: string;
      objectId: string;
      frame: number;
      strokes: BrushStroke[];
      newStroke?: BrushStroke;
      baseMask?: MaskCandidate | null;
      sourceWidth: number;
      sourceHeight: number;
      promptHash?: string;
    };
    const store = getMaskStore(init);
    const existing = store.read(clipId, objectId, frame);
    const validExisting = existing && existing.state !== "stale" ? existing : null;
    const width = validExisting?.width ?? baseMask?.width ?? 512;
    const height = validExisting?.height ?? baseMask?.height ?? 512;
    const mask = validExisting
      ? new Uint8Array(validExisting.mask)
      : baseMask
        ? new Uint8Array(baseMask.mask)
        : new Uint8Array(width * height);
    const delta = validExisting && newStroke ? [newStroke] : strokes;
    applyBrushStrokes(mask, width, height, delta, sourceWidth, sourceHeight, 512);
    const bbox = computeMaskBbox(mask, width, height);
    const candidate: MaskCandidate = { mask, width, height, score: validExisting?.score ?? baseMask?.score ?? 1, bbox };
    store.write(clipId, objectId, {
      frame,
      width,
      height,
      bbox,
      score: candidate.score,
      state: "prompted",
      modelId: validExisting?.modelId ?? "sam2.1-tiny-video",
      promptHash: promptHash ?? validExisting?.promptHash ?? "brush",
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

  registerMaskMethods(methods, getInit);
  registerTrackMethods(methods, getInit);
}
