"use client";

import { create } from "zustand";
import { toast } from "sonner";
import type { ClipSummary } from "@shared/clip-dto";
import type { MaskCandidate } from "@shared/selection";
import { engineCall } from "./engine-port";
import { humanError } from "./errors";
import { request } from "./ipc";
import {
  OBJECT_PALETTE,
  currentEditEpoch,
  extractFramePrompts,
  getFrameCandidate,
  invalidateSurroundingFrames,
  persistClipObjects,
  redecodeAfterUndo,
  saveClipObjectsNow,
  toStoredObjects,
  waitPendingSave,
} from "./objects-helpers";
import type { FrameCandidateSet, SceneObject, SelectionTool, StoredPromptEntry, TrackProgressState } from "./objects-helpers";

export { extractFramePrompts, getFrameCandidate, saveClipObjectsNow, toStoredObjects };
export type { FrameCandidateSet, SceneObject, SelectionTool, StoredPromptEntry, TrackProgressState };

interface HoverState {
  clipId: string;
  frame: number;
  candidate: MaskCandidate;
}

interface ObjectsState {
  objects: SceneObject[];
  activeObjectId: string | null;
  loadedClipId: string | null;
  toolMode: SelectionTool;
  brushSize: number;
  decodingBusy: boolean;
  trackingBusy: boolean;
  trackingProgress: TrackProgressState | null;
  frameMasks: Record<string, MaskCandidate | null>;
  frameMasksFrame: number;
  maskVersion: number;
  autoDetectBusy: boolean;
  hoverCandidate: HoverState | null;
  coverageByObject: Record<string, Record<number, string>>;
  setToolMode: (tool: SelectionTool) => void;
  setBrushSize: (size: number) => void;
  setFrameMasks: (frame: number, masks: Record<string, MaskCandidate | null>) => void;
  bumpMaskVersion: () => void;
  setAutoDetectBusy: (busy: boolean) => void;
  setDecodingBusy: (busy: boolean) => void;
  setHoverCandidate: (hover: HoverState | null) => void;
  setTrackingProgress: (progress: TrackProgressState | null) => void;
  resetObjectSelection: (clipId: string, objectId: string) => void;
  refreshCoverage: (clipId: string, objectIds?: string[]) => Promise<void>;
  loadClipObjects: (clipId: string | null) => Promise<void>;
  addObject: (clipId: string, frameCount: number) => SceneObject;
  commitPrompts: (
    id: string,
    entries: Array<Omit<StoredPromptEntry, "seq">>,
    candidates: MaskCandidate[],
    bestIndex: number,
    options?: { replaceFrame?: number; replaceKinds?: Array<StoredPromptEntry["kind"]> },
  ) => void;
  undoLastPrompt: (clip: ClipSummary, currentFrame: number) => Promise<boolean>;
  trackActiveObject: (clip: ClipSummary, anchorFrame: number, direction?: "both" | "forward" | "backward") => Promise<boolean>;
  cancelTracking: (clipId: string, objectId: string) => Promise<void>;
}

export const useObjectsStore = create<ObjectsState>((set, get) => ({
  objects: [],
  activeObjectId: null,
  loadedClipId: null,
  toolMode: "select",
  brushSize: 28,
  decodingBusy: false,
  trackingBusy: false,
  trackingProgress: null,
  frameMasks: {},
  frameMasksFrame: -1,
  maskVersion: 0,
  autoDetectBusy: false,
  hoverCandidate: null,
  coverageByObject: {},
  setToolMode: (toolMode) => set({ toolMode, hoverCandidate: toolMode === "select" ? get().hoverCandidate : null }),
  setBrushSize: (brushSize) => set({ brushSize: Math.max(6, Math.min(120, Math.round(brushSize))) }),
  setFrameMasks: (frame, masks) => set({ frameMasks: masks, frameMasksFrame: frame }),
  bumpMaskVersion: () => set({ maskVersion: get().maskVersion + 1 }),
  setAutoDetectBusy: (autoDetectBusy) => set({ autoDetectBusy }),
  setDecodingBusy: (decodingBusy) => set({ decodingBusy }),
  setHoverCandidate: (hoverCandidate) => set({ hoverCandidate }),
  setTrackingProgress: (trackingProgress) => set({ trackingProgress }),
  resetObjectSelection: (clipId, objectId) => {
    const current = get().objects;
    const target = current.find((o) => o.id === objectId && o.clipId === clipId);
    if (!target) return;
    const next = current.map((o) => (o.id === objectId ? { ...o, visible: true, locked: false, prompts: [], candidatesByFrame: {} } : o));
    const nextCoverage = { ...get().coverageByObject };
    delete nextCoverage[objectId];
    set({
      objects: next,
      coverageByObject: nextCoverage,
      frameMasks: { ...get().frameMasks, [objectId]: null },
      hoverCandidate: null,
      maskVersion: get().maskVersion + 1,
    });
    persistClipObjects(clipId, next);
    void engineCall("masks:deleteObject", { clipId, objectId }).catch(() => undefined);
  },
  refreshCoverage: async (clipId, objectIds) => {
    const ids = objectIds ?? get().objects.filter((o) => o.clipId === clipId).map((o) => o.id);
    if (ids.length === 0) return;
    const pairs = await Promise.all(
      ids.map(async (objectId) => {
        try {
          const res = await request("masks:coverage", { clipId, objectId });
          const entries: Record<number, string> = {};
          for (const item of res.coverage) entries[item.frame] = item.state;
          return [objectId, entries] as const;
        } catch {
          return [objectId, {}] as const;
        }
      }),
    );
    if (get().loadedClipId !== clipId) return;
    const next = { ...get().coverageByObject };
    for (const [id, map] of pairs) next[id] = map;
    set({ coverageByObject: next });
  },
  loadClipObjects: async (clipId) => {
    if (get().loadedClipId !== clipId) {
      set({
        loadedClipId: clipId,
        objects: [],
        activeObjectId: null,
        frameMasks: {},
        frameMasksFrame: -1,
        decodingBusy: false,
        hoverCandidate: null,
        coverageByObject: {},
      });
    }
    if (!clipId) return;
    const startEpoch = currentEditEpoch();
    await waitPendingSave(clipId).catch(() => undefined);
    const res = await request("objects:list", { clipId });
    if (get().loadedClipId !== clipId || currentEditEpoch() !== startEpoch) return;
    const raw = (res.objects as Array<Omit<SceneObject, "candidatesByFrame">>) ?? [];
    const stored: SceneObject[] = raw
      .filter((item) => item.clipId === clipId)
      .map((item) => ({ ...item, visible: true, candidatesByFrame: {} }));
    const active = stored.some((object) => object.id === get().activeObjectId) ? get().activeObjectId : (stored[0]?.id ?? null);
    set({ objects: stored, activeObjectId: active });
    void get().refreshCoverage(clipId, stored.map((o) => o.id));
  },
  addObject: (clipId, frameCount) => {
    const current = get().objects;
    const index = current.length;
    const obj: SceneObject = {
      id: crypto.randomUUID(),
      clipId,
      name: `Subject ${index + 1}`,
      color: OBJECT_PALETTE[index % OBJECT_PALETTE.length]!,
      order: index,
      locked: false,
      visible: true,
      solo: false,
      startFrame: 0,
      endFrame: Math.max(0, frameCount - 1),
      prompts: [],
      candidatesByFrame: {},
    };
    const next = [...current, obj];
    set({ objects: next, activeObjectId: obj.id });
    persistClipObjects(clipId, next);
    return obj;
  },
  commitPrompts: (id, entries, candidates, bestIndex, options) => {
    const current = get().objects;
    const target = current.find((o) => o.id === id);
    if (!target || target.locked || entries.length === 0) return;
    const frame = options?.replaceFrame ?? entries[0]!.frame;
    let seq = target.prompts.reduce((max, p) => Math.max(max, p.seq), -1) + 1;
    const added = entries.map((entry) => ({ ...entry, seq: seq++ }));
    const keptPrompts = target.prompts.filter((p) => {
      if (options?.replaceFrame !== undefined && p.frame === options.replaceFrame) return false;
      if (options?.replaceKinds && p.frame === frame && options.replaceKinds.includes(p.kind)) return false;
      return true;
    });
    const activeCandidate = candidates[bestIndex] ?? candidates[0] ?? null;
    const next = current.map((o) =>
      o.id === id
        ? {
            ...o,
            visible: true,
            prompts: [...keptPrompts, ...added],
            candidatesByFrame: { ...o.candidatesByFrame, [frame]: { candidates, candidateIndex: bestIndex } },
          }
        : o,
    );
    const nextCoverage = { ...get().coverageByObject, [id]: { ...(get().coverageByObject[id] ?? {}), [frame]: "prompted" } };
    const nextFrameMasks = get().frameMasksFrame === frame && activeCandidate ? { ...get().frameMasks, [id]: activeCandidate } : get().frameMasks;
    set({ objects: next, coverageByObject: nextCoverage, frameMasks: nextFrameMasks, hoverCandidate: null, maskVersion: get().maskVersion + 1 });
    persistClipObjects(target.clipId, next);
  },
  undoLastPrompt: async (clip, currentFrame) => {
    if (!clip.probe || get().decodingBusy || get().trackingBusy) return false;
    const target =
      get().objects.find((o) => o.clipId === clip.id && o.id === get().activeObjectId) ??
      get().objects.find((o) => o.clipId === clip.id);
    if (!target || target.prompts.length === 0) return false;
    const onFrame = target.prompts.filter((p) => p.frame === currentFrame);
    const pool = onFrame.length > 0 ? onFrame : target.prompts;
    const latestPrompt = pool.reduce((best, item) => (item.seq > best.seq ? item : best), pool[0]!);
    const frame = latestPrompt.frame;
    const remaining = target.prompts.filter((p) => p.seq !== latestPrompt.seq);
    if (remaining.length === 0) {
      get().resetObjectSelection(clip.id, target.id);
      return true;
    }
    const updatedBase: SceneObject = { ...target, prompts: remaining };
    set({ decodingBusy: true });
    try {
      const nextCandidates = { ...target.candidatesByFrame };
      const res = await redecodeAfterUndo(
        clip.id,
        updatedBase,
        frame,
        clip.probe.width,
        clip.probe.height,
        clip.probe.fps.num,
        clip.probe.fps.den,
      );
      if (res.candidates.length > 0) nextCandidates[frame] = { candidates: res.candidates, candidateIndex: res.bestIndex };
      else delete nextCandidates[frame];
      const nextObjects = get().objects.map((o) => (o.id === target.id ? { ...updatedBase, candidatesByFrame: nextCandidates } : o));
      const nextFrameMasks = get().frameMasksFrame === frame ? { ...get().frameMasks, [target.id]: res.activeMask } : get().frameMasks;
      set({ objects: nextObjects, frameMasks: nextFrameMasks, maskVersion: get().maskVersion + 1 });
      persistClipObjects(clip.id, nextObjects);
      await invalidateSurroundingFrames(clip.id, updatedBase, frame, clip.probe.frameCount);
      set({ maskVersion: get().maskVersion + 1 });
      void get().refreshCoverage(clip.id, [target.id]);
      return true;
    } catch (error) {
      toast.error(humanError(error));
      return false;
    } finally {
      set({ decodingBusy: false });
    }
  },
  trackActiveObject: async (clip, anchorFrame, direction = "both") => {
    if (!clip.probe || clip.proxyState !== "ready") {
      toast.warning("Wait for the video preview to finish.");
      return false;
    }
    const active =
      get().objects.find((o) => o.clipId === clip.id && o.id === get().activeObjectId) ??
      get().objects.find((o) => o.clipId === clip.id);
    if (!active || active.prompts.length === 0) {
      toast.warning("Select a subject before tracking.");
      return false;
    }
    if (get().trackingBusy) return false;
    const total = Math.max(1, clip.probe.frameCount);
    set({
      trackingBusy: true,
      hoverCandidate: null,
      trackingProgress: { clipId: clip.id, objectId: active.id, frame: anchorFrame, completed: 0, total, fps: 0, etaSec: 0 },
    });
    try {
      await saveClipObjectsNow(clip.id, get().objects);
      const res = await request("track:run", {
        clipId: clip.id,
        objectId: active.id,
        direction,
        anchorFrame,
        minFrame: 0,
        maxFrame: total - 1,
      });
      set({ maskVersion: get().maskVersion + 1 });
      await get().refreshCoverage(clip.id, [active.id]);
      toast.success(`Tracked subject across ${res.frames} frames.`);
      return true;
    } catch (error) {
      const msg = humanError(error);
      if (msg.toLowerCase().includes("cancel")) toast("Tracking canceled");
      else toast.error(msg);
      set({ maskVersion: get().maskVersion + 1 });
      await get().refreshCoverage(clip.id, [active.id]);
      return false;
    } finally {
      set({ trackingBusy: false, trackingProgress: null });
    }
  },
  cancelTracking: async (clipId, objectId) => {
    await request("track:cancel", { clipId, objectId }).catch(() => undefined);
  },
}));
