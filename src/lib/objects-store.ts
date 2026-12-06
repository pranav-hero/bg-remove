"use client";

import { create } from "zustand";
import { toast } from "sonner";
import type { BrushStroke, MaskCandidate, PromptBox, PromptPoint } from "@shared/selection";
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
  candidates: MaskCandidate[];
  candidateIndex: number;
}

const PALETTE = ["#38bdf8", "#f472b6", "#4ade80", "#fbbf24", "#a78bfa", "#fb7185", "#2dd4bf", "#f97316"];

interface ObjectsState {
  tool: ToolMode;
  brushSize: number;
  brushHardness: number;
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
  setFrameMasks: (frame: number, masks: Record<string, MaskCandidate | null>) => void;
  bumpMaskVersion: () => void;
  setTool: (tool: ToolMode) => void;
  setBrushSize: (size: number) => void;
  setBrushHardness: (hardness: number) => void;
  setEmbeddingStatus: (frame: number | null, busy: boolean) => void;
  loadClipObjects: (clipId: string | null) => Promise<void>;
  addObject: (clipId: string, frameCount: number) => SceneObject;
  selectObject: (id: string | null) => void;
  updateObject: (id: string, patch: Partial<SceneObject>, recordHistory?: boolean) => void;
  removeObject: (id: string) => void;
  moveObject: (id: string, delta: -1 | 1) => void;
  cycleCandidate: (id: string) => void;
  commitPrompt: (
    id: string,
    entry: Omit<StoredPromptEntry, "seq">,
    candidates: MaskCandidate[],
    bestIndex: number,
  ) => void;
  undo: (clipId: string) => void;
  redo: (clipId: string) => void;
}

function cloneObjects(list: SceneObject[]): SceneObject[] {
  return list.map((item) => ({
    ...item,
    prompts: item.prompts.map((p) => ({ ...p })),
    candidates: item.candidates,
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
  brushHardness: 90,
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
  setFrameMasks: (frame, masks) => set({ frameMasks: masks, frameMasksFrame: frame }),
  bumpMaskVersion: () => set({ maskVersion: get().maskVersion + 1 }),
  setTool: (tool) => set({ tool }),
  setBrushSize: (brushSize) => set({ brushSize: Math.max(4, Math.min(200, brushSize)) }),
  setBrushHardness: (brushHardness) => set({ brushHardness: Math.max(0, Math.min(100, brushHardness)) }),
  setEmbeddingStatus: (embeddingReadyFrame, embeddingBusy) => set({ embeddingReadyFrame, embeddingBusy }),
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
      });
    }
    if (!clipId) return;
    const res = await request("objects:list", { clipId });
    if (get().loadedClipId !== clipId) return;
    const raw = (res.objects as Array<Omit<SceneObject, "candidates" | "candidateIndex">>) ?? [];
    const stored: SceneObject[] = raw
      .filter((item) => item.clipId === clipId)
      .map((item) => ({
        ...item,
        candidates: [],
        candidateIndex: 0,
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
  },
  addObject: (clipId, frameCount) => {
    const current = get().objects;
    const past = [...get().past.slice(-29), cloneObjects(current)];
    const index = current.length;
    const obj: SceneObject = {
      id: crypto.randomUUID(),
      clipId,
      name: `Object ${index + 1}`,
      color: PALETTE[index % PALETTE.length]!,
      order: index,
      locked: false,
      visible: true,
      solo: false,
      startFrame: 0,
      endFrame: Math.max(0, frameCount - 1),
      prompts: [],
      candidates: [],
      candidateIndex: 0,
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
    set({ objects: next, activeObjectId: active, past, future: [] });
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
  cycleCandidate: (id) => {
    const next = get().objects.map((o) => {
      if (o.id !== id || o.candidates.length <= 1) return o;
      return { ...o, candidateIndex: (o.candidateIndex + 1) % o.candidates.length };
    });
    set({ objects: next });
  },
  commitPrompt: (id, entry, candidates, bestIndex) => {
    const current = get().objects;
    const target = current.find((o) => o.id === id);
    if (!target || target.locked) return;
    const past = [...get().past.slice(-29), cloneObjects(current)];
    const seq = target.prompts.length;
    const next = current.map((o) =>
      o.id === id
        ? {
            ...o,
            prompts: [...o.prompts, { ...entry, seq }],
            candidates,
            candidateIndex: bestIndex,
          }
        : o,
    );
    set({ objects: next, past, future: [] });
    persist(target.clipId, next);
  },
  undo: (clipId) => {
    const past = get().past;
    if (past.length === 0) return;
    const previous = past[past.length - 1]!;
    const future = [cloneObjects(get().objects), ...get().future.slice(0, 29)];
    set({ objects: previous, past: past.slice(0, -1), future });
    persist(clipId, previous);
  },
  redo: (clipId) => {
    const future = get().future;
    if (future.length === 0) return;
    const next = future[0]!;
    const past = [...get().past.slice(-29), cloneObjects(get().objects)];
    set({ objects: next, past, future: future.slice(1) });
    persist(clipId, next);
  },
}));
