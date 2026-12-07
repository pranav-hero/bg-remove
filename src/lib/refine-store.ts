"use client";

import { create } from "zustand";
import type { BackgroundSource } from "@shared/background";
import { DEFAULT_EDGE_PARAMS, DEFAULT_REFINE_SETTINGS } from "@shared/refine-params";
import type { EdgeParams, RefineSettings } from "@shared/refine-params";
import type { Settings } from "@shared/settings";
import { request } from "./ipc";

export type RefinePreset = "clean" | "hair" | "soft";

export interface ClipRefineEntry {
  refine: RefineSettings;
  background: BackgroundSource;
}

export interface RefinePreviewData {
  clipId: string;
  objectId: string;
  frame: number;
  roi: { x: number; y: number; width: number; height: number };
  alpha: Float32Array;
  spaceWidth?: number;
  spaceHeight?: number;
}

interface RefineState {
  byClip: Record<string, ClipRefineEntry>;
  defaults: ClipRefineEntry;
  hydrate: (settings: Settings) => void;
  previewBusy: boolean;
  previewEpoch: number;
  preview: RefinePreviewData | null;
  setPreview: (preview: RefinePreviewData | null) => void;
  getForClip: (clipId: string | null) => ClipRefineEntry;
  updateRefine: (clipId: string, patch: Partial<RefineSettings>) => void;
  updateEdge: (clipId: string, patch: Partial<EdgeParams>) => void;
  applyPreset: (clipId: string, preset: RefinePreset) => void;
  setBackground: (clipId: string, background: BackgroundSource) => void;
  applyToAllClips: (clipIds: string[], sourceClipId: string) => void;
  setPreviewBusy: (busy: boolean) => void;
  bumpEpoch: () => number;
}

const DEFAULT_ENTRY: ClipRefineEntry = {
  refine: DEFAULT_REFINE_SETTINGS,
  background: { kind: "transparent" },
};

export function refineFromQualityDefaults(quality: Settings["qualityDefaults"]): RefineSettings {
  return {
    ...DEFAULT_REFINE_SETTINGS,
    tier: quality.tier,
    edge: { ...DEFAULT_EDGE_PARAMS, featherPx: quality.edgeFeatherPx, shrinkGrowPx: quality.edgeShrinkPx },
    decontaminate: quality.decontaminate,
    stabilize: quality.stabilize,
  };
}

function qualityDefaultsOf(refine: RefineSettings): Settings["qualityDefaults"] {
  return {
    tier: refine.tier,
    edgeFeatherPx: refine.edge.featherPx,
    edgeShrinkPx: refine.edge.shrinkGrowPx,
    decontaminate: refine.decontaminate,
    stabilize: refine.stabilize,
  };
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingByClip: Record<string, ClipRefineEntry> | null = null;
let pendingQuality: Settings["qualityDefaults"] | null = null;

function schedulePersist(byClip: Record<string, ClipRefineEntry> | null, quality: Settings["qualityDefaults"] | null): void {
  if (byClip) pendingByClip = byClip;
  if (quality) pendingQuality = quality;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const clipPatch = pendingByClip;
    const qualityPatch = pendingQuality;
    pendingByClip = null;
    pendingQuality = null;
    void request("settings:update", {
      ...(clipPatch ? { refineByClip: clipPatch } : {}),
      ...(qualityPatch ? { qualityDefaults: qualityPatch } : {}),
    }).catch(() => undefined);
  }, 350);
}

export const useRefineStore = create<RefineState>((set, get) => ({
  byClip: {},
  defaults: DEFAULT_ENTRY,
  hydrate: (settings) => {
    const byClip: Record<string, ClipRefineEntry> = {};
    for (const [clipId, entry] of Object.entries(settings.refineByClip)) {
      byClip[clipId] = { refine: entry.refine, background: entry.background };
    }
    set({ byClip, defaults: { ...get().defaults, refine: refineFromQualityDefaults(settings.qualityDefaults) } });
  },
  previewBusy: false,
  previewEpoch: 0,
  preview: null,
  setPreview: (preview) => set({ preview }),
  getForClip: (clipId) => {
    if (!clipId) return get().defaults;
    return get().byClip[clipId] ?? get().defaults;
  },
  updateRefine: (clipId, patch) => {
    const current = get().byClip[clipId] ?? get().defaults;
    const nextRefine = { ...current.refine, ...patch };
    const byClip = { ...get().byClip, [clipId]: { ...current, refine: nextRefine } };
    set({ byClip, defaults: { ...get().defaults, refine: nextRefine } });
    schedulePersist(byClip, qualityDefaultsOf(nextRefine));
  },
  updateEdge: (clipId, patch) => {
    const current = get().byClip[clipId] ?? get().defaults;
    const nextRefine = { ...current.refine, edge: { ...current.refine.edge, ...patch } };
    const byClip = { ...get().byClip, [clipId]: { ...current, refine: nextRefine } };
    set({ byClip, defaults: { ...get().defaults, refine: nextRefine } });
    schedulePersist(byClip, qualityDefaultsOf(nextRefine));
  },
  applyPreset: (clipId, preset) => {
    const current = get().byClip[clipId] ?? get().defaults;
    const nextEdge: EdgeParams =
      preset === "clean"
        ? { ...DEFAULT_EDGE_PARAMS, shrinkGrowPx: -1, featherPx: 0.5, clipBlack: 0.05, clipWhite: 0.95 }
        : preset === "hair"
          ? { ...DEFAULT_EDGE_PARAMS, featherPx: 1.5, smoothPx: 0.5 }
          : { ...DEFAULT_EDGE_PARAMS, featherPx: 4, softness: 0.25, smoothPx: 1.5 };
    const nextRefine: RefineSettings = {
      ...current.refine,
      hairDetail: preset === "hair" ? 0.85 : preset === "clean" ? 0.35 : 0.5,
      edge: nextEdge,
    };
    const byClip = { ...get().byClip, [clipId]: { ...current, refine: nextRefine } };
    set({ byClip, defaults: { ...get().defaults, refine: nextRefine } });
    schedulePersist(byClip, qualityDefaultsOf(nextRefine));
  },
  setBackground: (clipId, background) => {
    const current = get().byClip[clipId] ?? get().defaults;
    const byClip = { ...get().byClip, [clipId]: { ...current, background } };
    set({ byClip });
    schedulePersist(byClip, null);
  },
  applyToAllClips: (clipIds, sourceClipId) => {
    const source = get().byClip[sourceClipId] ?? get().defaults;
    const byClip = { ...get().byClip };
    for (const id of clipIds) {
      byClip[id] = {
        refine: { ...source.refine, edge: { ...source.refine.edge } },
        background: { ...source.background },
      };
    }
    set({ byClip });
    schedulePersist(byClip, null);
  },
  setPreviewBusy: (previewBusy) => set({ previewBusy }),
  bumpEpoch: () => {
    const next = get().previewEpoch + 1;
    set({ previewEpoch: next });
    return next;
  },
}));
