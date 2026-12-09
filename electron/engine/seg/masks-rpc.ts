import type { EngineInitConfig } from "../../../shared/engine-protocol";
import type { MaskCandidate } from "../../../shared/selection";
import type { MethodMap } from "../media";
import { getMaskStore } from "./state";

export function registerMaskMethods(methods: MethodMap, getInit: () => EngineInitConfig | null): void {
  methods.set("masks:read", async (params) => {
    const init = getInit();
    const { clipId, objectId, frame } = params as { clipId: string; objectId: string; frame: number };
    const rec = getMaskStore(init).read(clipId, objectId, frame);
    if (!rec || rec.state === "stale") return { found: false };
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

  methods.set("masks:deleteFrame", async (params) => {
    const init = getInit();
    const { clipId, objectId, frame } = params as { clipId: string; objectId: string; frame: number };
    return { deleted: getMaskStore(init).deleteFrame(clipId, objectId, frame) };
  });

  methods.set("masks:coverage", async (params) => {
    const init = getInit();
    const { clipId, objectId } = params as { clipId: string; objectId: string };
    return { coverage: getMaskStore(init).coverage(clipId, objectId) };
  });

  methods.set("masks:deleteObject", async (params) => {
    const init = getInit();
    const { clipId, objectId } = params as { clipId: string; objectId: string };
    getMaskStore(init).deleteObject(clipId, objectId);
    return { deleted: true };
  });
}
