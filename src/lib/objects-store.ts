"use client";

import { create } from "zustand";
import { toast } from "sonner";
import type { BrushStroke, MaskCandidate, PromptBox, PromptPoint } from "@shared/selection";
import { engineCall } from "./engine-port";
import { humanError } from "./errors";
import { request } from "./ipc";

export type ToolMode = "select" | "box" | "brush-add" | "brush-erase" | "hand";

export interface StoredPromptEntry {
  frame: number;
  kind: "point" | "box" | "brush" | "mask";
  payload: unknown;
  label: number;
  seq: number;
}

export interface FrameCandidateSet {
  candidates: MaskCandidate[];
  candidateIndex: number;
}

export interface SceneObject {
  id: string;
  clipId: string;
  name: string;
  color: string;
  order: number;
  locked: boolean;
  visible: boolean;
  solo: boolean;
  startFrame: number;
  endFrame: number;
  prompts: StoredPromptEntry[];
  candidatesByFrame: Record<number, FrameCandidateSet>;
}

export interface TrackProgressState {
  objectId: string;
  completed: number;
  total: number;
  etaMs: number;
  fps: number;
}

const PALETTE = ["#38bdf8", "#f472b6", "#4ade80", "#fbbf24", "#a78bfa", "#fb7185", "#2dd4bf", "#f97316"];

export function getFrameCandidate(obj: SceneObject, frame: number): MaskCandidate | null {
  const entry = obj.candidatesByFrame[frame];
  if (!entry) return null;
  return entry.candidates[entry.candidateIndex] ?? entry.candidates[0] ?? null;
}

interface ObjectsState {
  tool: ToolMode;
  brushSize: number;
  objects: SceneObject[];
  activeObjectId: string | null;
  past: SceneObject[][];
  future: SceneObject[][];
  loadedClipId: string | null;
  embeddingReadyFrame: number | null;
  embeddingBusy: boolean;
  frameMasks: Record<string, MaskCandidate | null>;
  frameMasksFrame: number;
  maskVersion: number;
  coverageByObject: Record<string, Record<number, string>>;
  tracking: TrackProgressState | null;
  setFrameMasks: (frame: number, masks: Record<string, MaskCandidate | null>) => void;
  bumpMaskVersion: () => void;
  setTool: (tool: ToolMode) => void;
  setBrushSize: (size: number) => void;
  setEmbeddingStatus: (frame: number | null, busy: boolean) => void;
  setTracking: (tracking: TrackProgressState | null) => void;
  setCoverageFrames: (objectId: string, frames: number[], state: string | null) => void;
  refreshCoverage: (clipId: string, objectIds?: string[]) => Promise<void>;
  loadClipObjects: (clipId: string | null) => Promise<void>;
  addObject: (clipId: string, frameCount: number) => SceneObject;
  selectObject: (id: string | null) => void;
  updateObject: (id: string, patch: Partial<SceneObject>, recordHistory?: boolean) => void;
  removeObject: (id: string) => void;
  moveObject: (id: string, delta: -1 | 1) => void;
  cycleCandidate: (id: string, frame: number) => void;
  commitPrompt: (
    id: string,
    entry: Omit<StoredPromptEntry, "seq">,
    candidates: MaskCandidate[],
    bestIndex: number,
  ) => void;
  removePrompt: (id: string, seq: number) => { removedFrame: number; remainingOnFrame: number } | null;
  undo: (clipId: string) => void;
  redo: (clipId: string) => void;
}

function cloneObjects(list: SceneObject[]): SceneObject[] {
  return list.map((item) => ({
    ...item,
    prompts: item.prompts.map((p) => ({ ...p })),
    candidatesByFrame: { ...item.candidatesByFrame },
  }));
}

export function toStoredObjects(objects: SceneObject[], clipId: string): Array<Record<string, unknown>> {
  return objects
    .filter((obj) => obj.clipId === clipId)
    .map((obj, index) => ({
      id: obj.id,
      clipId: obj.clipId,
      name: obj.name,
      color: obj.color,
      order: index,
      locked: obj.locked,
      visible: obj.visible,
      solo: obj.solo,
      startFrame: obj.startFrame,
      endFrame: obj.endFrame,
      prompts: obj.prompts,
    }));
}

function persist(clipId: string, objects: SceneObject[]): void {
  void request("objects:save", { clipId, objects: toStoredObjects(objects, clipId) }).catch((error: unknown) =>
    toast.error(humanError(error)),
  );
}

function syncSnapshotToMasks(
  clipId: string,
  previous: SceneObject[],
  current: SceneObject[],
  frame: number,
  prevMasks: Record<string, MaskCandidate | null>,
): Record<string, MaskCandidate | null> {
  const nextMasks: Record<string, MaskCandidate | null> = {};
  for (const obj of current) {
    const prevObj = previous.find((p) => p.id === obj.id);
    const cand = getFrameCandidate(obj, frame);
    if (cand) {
      nextMasks[obj.id] = cand;
      void engineCall("masks:write", {
        clipId,
        objectId: obj.id,
        frame,
        candidate: cand,
        state: "edited",
      }).catch(() => undefined);
    } else if (prevObj && getFrameCandidate(prevObj, frame)) {
      nextMasks[obj.id] = null;
      void engineCall("masks:invalidate", { clipId, objectId: obj.id, fromFrame: frame, toFrame: frame }).catch(() => undefined);
    } else if (prevMasks[obj.id]) {
      nextMasks[obj.id] = prevMasks[obj.id] ?? null;
    } else {
      nextMasks[obj.id] = null;
    }
  }
  return nextMasks;
}

export function extractFramePrompts(
  obj: SceneObject,
  frame: number,
): { points: PromptPoint[]; box: PromptBox | null; strokes: BrushStroke[] } {
  const points: PromptPoint[] = [];
  let box: PromptBox | null = null;
  const strokes: BrushStroke[] = [];
  for (const entry of obj.prompts) {
    if (entry.frame !== frame) continue;
    if (entry.kind === "point") {
      const pt = entry.payload as { x: number; y: number };
      points.push({ x: pt.x, y: pt.y, label: entry.label === 0 ? 0 : 1 });
    } else if (entry.kind === "box") {
      box = entry.payload as PromptBox;
    } else if (entry.kind === "brush") {
      strokes.push(entry.payload as BrushStroke);
    }
  }
  return { points, box, strokes };
}

export const useObjectsStore = create<ObjectsState>((set, get) => ({
  tool: "select",
  brushSize: 24,
  objects: [],
  activeObjectId: null,
  past: [],
  future: [],
  loadedClipId: null,
  embeddingReadyFrame: null,
  embeddingBusy: false,
  frameMasks: {},
  frameMasksFrame: -1,
  maskVersion: 0,
  coverageByObject: {},
  tracking: null,
  setFrameMasks: (frame, masks) => set({ frameMasks: masks, frameMasksFrame: frame }),
  bumpMaskVersion: () => set({ maskVersion: get().maskVersion + 1 }),
  setTool: (tool) => set({ tool }),
  setBrushSize: (brushSize) => set({ brushSize: Math.max(4, Math.min(200, brushSize)) }),
  setEmbeddingStatus: (embeddingReadyFrame, embeddingBusy) => set({ embeddingReadyFrame, embeddingBusy }),
  setTracking: (tracking) => set({ tracking }),
  setCoverageFrames: (objectId, frames, state) => {
    const prev = get().coverageByObject;
    const map = { ...(prev[objectId] ?? {}) };
    for (const f of frames) {
      if (state === null) delete map[f];
      else map[f] = state;
    }
    set({ coverageByObject: { ...prev, [objectId]: map } });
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
        past: [],
        future: [],
        frameMasks: {},
        frameMasksFrame: -1,
        embeddingReadyFrame: null,
        embeddingBusy: false,
        coverageByObject: {},
      });
    }
    if (!clipId) return;
    const res = await request("objects:list", { clipId });
    if (get().loadedClipId !== clipId) return;
    const raw = (res.objects as Array<Omit<SceneObject, "candidatesByFrame">>) ?? [];
    const stored: SceneObject[] = raw
      .filter((item) => item.clipId === clipId)
      .map((item) => ({
        ...item,
        candidatesByFrame: {},
      }));
    const pending = get().objects.filter(
      (object) => object.clipId === clipId && !stored.some((entry) => entry.id === object.id),
    );
    const objects = [...stored, ...pending];
    const active = objects.some((object) => object.id === get().activeObjectId)
      ? get().activeObjectId
      : (objects[0]?.id ?? null);
    set({
      objects,
      activeObjectId: active,
      past: [],
      future: [],
    });
    void get().refreshCoverage(clipId, objects.map((o) => o.id));
  },
  addObject: (clipId, frameCount) => {
    const current = get().objects;
    const past = [...get().past.slice(-29), cloneObjects(current)];
    const index = current.length;
    const obj: SceneObject = {
      id: crypto.randomUUID(),
      clipId,
      name: `Subject ${index + 1}`,
      color: PALETTE[index % PALETTE.length]!,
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
    set({ objects: next, activeObjectId: obj.id, past, future: [] });
    persist(clipId, next);
    return obj;
  },
  selectObject: (activeObjectId) => set({ activeObjectId }),
  updateObject: (id, patch, recordHistory = true) => {
    const current = get().objects;
    const target = current.find((o) => o.id === id);
    if (!target) return;
    const past = recordHistory ? [...get().past.slice(-29), cloneObjects(current)] : get().past;
    const next = current.map((o) => (o.id === id ? { ...o, ...patch } : o));
    set({ objects: next, past, future: recordHistory ? [] : get().future });
    persist(target.clipId, next);
  },
  removeObject: (id) => {
    const current = get().objects;
    const target = current.find((o) => o.id === id);
    if (!target) return;
    const past = [...get().past.slice(-29), cloneObjects(current)];
    const next = current.filter((o) => o.id !== id);
    const active = get().activeObjectId === id ? (next[0]?.id ?? null) : get().activeObjectId;
    const nextCoverage = { ...get().coverageByObject };
    delete nextCoverage[id];
    set({ objects: next, activeObjectId: active, past, future: [], coverageByObject: nextCoverage });
    persist(target.clipId, next);
  },
  moveObject: (id, delta) => {
    const current = [...get().objects];
    const index = current.findIndex((o) => o.id === id);
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return;
    const past = [...get().past.slice(-29), cloneObjects(current)];
    const [moved] = current.splice(index, 1);
    current.splice(nextIndex, 0, moved!);
    set({ objects: current, past, future: [] });
    persist(moved!.clipId, current);
  },
  cycleCandidate: (id, frame) => {
    const next = get().objects.map((o) => {
      if (o.id !== id) return o;
      const setForFrame = o.candidatesByFrame[frame];
      if (!setForFrame || setForFrame.candidates.length <= 1) return o;
      const candidateIndex = (setForFrame.candidateIndex + 1) % setForFrame.candidates.length;
      return {
        ...o,
        candidatesByFrame: {
          ...o.candidatesByFrame,
          [frame]: { candidates: setForFrame.candidates, candidateIndex },
        },
      };
    });
    set({ objects: next });
  },
  commitPrompt: (id, entry, candidates, bestIndex) => {
    const current = get().objects;
    const target = current.find((o) => o.id === id);
    if (!target || target.locked) return;
    const past = [...get().past.slice(-29), cloneObjects(current)];
    const seq = target.prompts.reduce((max, p) => Math.max(max, p.seq), -1) + 1;
    const activeCandidate = candidates[bestIndex] ?? candidates[0] ?? null;
    const next = current.map((o) =>
      o.id === id
        ? {
            ...o,
            prompts: [...o.prompts, { ...entry, seq }],
            candidatesByFrame: {
              ...o.candidatesByFrame,
              [entry.frame]: { candidates, candidateIndex: bestIndex },
            },
          }
        : o,
    );
    const nextCoverage = {
      ...get().coverageByObject,
      [id]: {
        ...(get().coverageByObject[id] ?? {}),
        [entry.frame]: entry.kind === "brush" ? "edited" : "prompted",
      },
    };
    const nextFrameMasks =
      get().frameMasksFrame === entry.frame && activeCandidate
        ? { ...get().frameMasks, [id]: activeCandidate }
        : get().frameMasks;
    set({
      objects: next,
      past,
      future: [],
      coverageByObject: nextCoverage,
      frameMasks: nextFrameMasks,
      maskVersion: get().maskVersion + 1,
    });
    persist(target.clipId, next);
  },
  removePrompt: (id, seq) => {
    const current = get().objects;
    const target = current.find((o) => o.id === id);
    if (!target || target.locked) return null;
    const entry = target.prompts.find((p) => p.seq === seq);
    if (!entry) return null;
    const past = [...get().past.slice(-29), cloneObjects(current)];
    const remainingPrompts = target.prompts.filter((p) => p.seq !== seq);
    const remainingOnFrame = remainingPrompts.filter((p) => p.frame === entry.frame).length;
    const nextCandidates = { ...target.candidatesByFrame };
    if (remainingOnFrame === 0) delete nextCandidates[entry.frame];
    const next = current.map((o) =>
      o.id === id ? { ...o, prompts: remainingPrompts, candidatesByFrame: nextCandidates } : o,
    );
    const nextCoverage = { ...get().coverageByObject };
    if (remainingOnFrame === 0) {
      const objCov = { ...(nextCoverage[id] ?? {}) };
      delete objCov[entry.frame];
      nextCoverage[id] = objCov;
    }
    const nextFrameMasks =
      remainingOnFrame === 0 && get().frameMasksFrame === entry.frame
        ? { ...get().frameMasks, [id]: null }
        : get().frameMasks;
    set({
      objects: next,
      past,
      future: [],
      coverageByObject: nextCoverage,
      frameMasks: nextFrameMasks,
      maskVersion: get().maskVersion + 1,
    });
    persist(target.clipId, next);
    return { removedFrame: entry.frame, remainingOnFrame };
  },
  undo: (clipId) => {
    const past = get().past;
    if (past.length === 0) return;
    const current = get().objects;
    const previous = past[past.length - 1]!;
    const future = [cloneObjects(current), ...get().future.slice(0, 29)];
    const frame = get().frameMasksFrame;
    const frameMasks = frame >= 0 ? syncSnapshotToMasks(clipId, current, previous, frame, get().frameMasks) : get().frameMasks;
    set({ objects: previous, past: past.slice(0, -1), future, frameMasks, maskVersion: get().maskVersion + 1 });
    persist(clipId, previous);
  },
  redo: (clipId) => {
    const future = get().future;
    if (future.length === 0) return;
    const current = get().objects;
    const next = future[0]!;
    const past = [...get().past.slice(-29), cloneObjects(current)];
    const frame = get().frameMasksFrame;
    const frameMasks = frame >= 0 ? syncSnapshotToMasks(clipId, current, next, frame, get().frameMasks) : get().frameMasks;
    set({ objects: next, past, future: future.slice(1), frameMasks, maskVersion: get().maskVersion + 1 });
    persist(clipId, next);
  },
}));
