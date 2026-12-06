import { app } from "electron";
import { join } from "node:path";
import type { EngineInitConfig } from "../../../shared/engine-protocol";
import { AppError } from "../../../shared/app-error";
import { InferenceManager } from "../infer/manager";
import { MaskCacheStore } from "../masks/store";
import type { MethodMap } from "../media";
import { VideoTracker } from "../track/tracker";
import { trackBidirectional } from "../track/advanced";
import { EmbeddingService } from "./embeddings";
import { MaskDecoderService } from "./decoder";
import type { ResourceMode } from "../infer/types";
import { computeMaskRoi, upsampleMaskRoi } from "../refine/geometry";
import { applyEdgeOps } from "../refine/edge-ops";
import type { RefineSettings } from "../../../shared/refine-params";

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
    const { clipId, frame, points, box, strokes, sourceWidth, sourceHeight, modelId } = params as {
      clipId: string;
      frame: number;
      points: Array<{ x: number; y: number; label: 0 | 1 }>;
      box?: { x1: number; y1: number; x2: number; y2: number } | null;
      strokes?: Array<{ mode: "add" | "erase"; radiusPx: number; points: Array<{ x: number; y: number }> }>;
      sourceWidth: number;
      sourceHeight: number;
      modelId?: string;
    };
    const emb = getEmbeddingService(init).cache.get(clipId, frame, modelId ?? "sam2.1-tiny-video");
    if (!emb) throw new AppError("E_NOT_FOUND", "frame embedding not ready", true);
    const decoded = await getDecoderService(init).decodeFromEmbeddings(emb, {
      points,
      box,
      strokes,
      sourceWidth,
      sourceHeight,
    });
    return {
      candidates: decoded.candidates,
      bestIndex: decoded.bestIndex,
      decodeMs: decoded.decodeMs,
    };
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
    const loadRgb = async (f: number) => {
      const frameData = (await readFrame(
        { input: proxyPath, frame: f, fpsNum, fpsDen, modelSize: 512, sourceWidth, sourceHeight },
        controller.signal,
      )) as { data: Buffer };
      return frameData.data;
    };
    try {
      if (direction === "both") {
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
          signal: controller.signal,
        });
        return { frames: res.forwardFrames + res.backwardFrames };
      }
      const endFrame = direction === "forward" ? maxFrame : minFrame;
      return await tracker.trackRange({
        clipId,
        objectId,
        promptHash,
        startFrame: anchorFrame,
        endFrame,
        sourceWidth,
        sourceHeight,
        promptsByFrame: map,
        loadRgb,
        onProgress: (progress) => {
          process.parentPort?.postMessage({ kind: "event", method: "progress", params: { id: objectId, requestId, ...progress } });
        },
        signal: controller.signal,
      });
    } finally {
      trackControllers.delete(`${clipId}:${objectId}`);
    }
  });

  methods.set("track:cancel", async (params) => {
    const { clipId, objectId } = params as { clipId: string; objectId: string };
    trackControllers.get(`${clipId}:${objectId}`)?.abort();
    return { canceled: true };
  });

  methods.set("refine:previewFrame", async (params) => {
    const init = getInit();
    const { clipId, objectId, frame, refine } = params as {
      clipId: string;
      objectId: string;
      frame: number;
      refine: RefineSettings;
    };
    const rec = getMaskStore(init).read(clipId, objectId, frame);
    if (!rec) return { skipped: true };
    const srcW = rec.sourceWidth ?? 1920;
    const srcH = rec.sourceHeight ?? 1080;
    const roi = computeMaskRoi(rec.bbox, rec.width, rec.height, srcW, srcH, 48);
    if (roi.width <= 0 || roi.height <= 0) return { skipped: true };
    const hi = upsampleMaskRoi(rec.mask, rec.width, rec.height, srcW, srcH, roi, { hairDetail: refine.hairDetail });
    const alpha = applyEdgeOps(hi.prob, roi.width, roi.height, srcH, refine.edge);
    return { skipped: false, roi, alpha };
  });
}
