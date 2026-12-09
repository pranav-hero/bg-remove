import { AppError } from "../../../shared/app-error";
import type { EngineInitConfig } from "../../../shared/engine-protocol";
import type { RefineSettings } from "../../../shared/refine-params";
import type { BrushStroke, PromptPoint } from "../../../shared/selection";
import { resolveBinaries } from "../ffmpeg";
import type { MethodMap } from "../media";
import { trackBidirectional } from "../track/advanced";
import { VideoTracker } from "../track/tracker";
import { computeRefinePreview } from "./preview-service";
import { createProxyStreamLoader } from "./proxy-loader";
import {
  getDecoderService,
  getEmbeddingService,
  getInferenceManager,
  getMaskStore,
  modelsRoot,
} from "./state";

const trackControllers = new Map<string, AbortController>();

export function registerTrackMethods(methods: MethodMap, getInit: () => EngineInitConfig | null): void {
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
      promptsByFrame: Array<[number, { points: PromptPoint[]; box?: { x1: number; y1: number; x2: number; y2: number } | null; strokes: BrushStroke[] }]>;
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
          loadRgb: streamLoader.load,
          onPhase: async (_phase, startFrame, endFrame) => {
            await streamLoader.configureRange(startFrame, endFrame);
          },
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
    return computeRefinePreview({
      init,
      manager: getInferenceManager(),
      modelsRoot: modelsRoot(init),
      maskStore: getMaskStore(init),
      methods,
      signal,
      clipId,
      objectIds: ids,
      frame,
      proxyPath,
      fpsNum,
      fpsDen,
      sourceWidth,
      sourceHeight,
      refine,
    });
  });
}
