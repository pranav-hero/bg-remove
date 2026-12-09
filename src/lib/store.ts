"use client";

import { create } from "zustand";
import { toast } from "sonner";
import type { ClipSummary } from "@shared/clip-dto";
import type { Settings } from "@shared/settings";
import type { EventPayloads } from "@shared/ipc-contracts";
import { request } from "./ipc";

export type DisplayMode = "source" | "cutout";
export type EngineStatus = "stopped" | "starting" | "running" | "failed";

export interface ClipProgress {
  stage: "probe" | "thumbnail" | "proxy";
  percent: number;
  done: boolean;
  error: string | null;
}

interface ViewerState {
  frame: number;
  frameCount: number;
  playing: boolean;
  inPoint: number;
  outPoint: number;
  zoom: number;
  panX: number;
  panY: number;
  mode: DisplayMode;
  fit: boolean;
}

interface AppState {
  clips: ClipSummary[];
  selectedId: string | null;
  settings: Settings | null;
  engineStatus: EngineStatus;
  progress: Record<string, ClipProgress>;
  importing: number;
  viewer: ViewerState;
  setClips: (clips: ClipSummary[]) => void;
  setSelected: (id: string | null) => void;
  setSettings: (settings: Settings) => void;
  setEngineStatus: (status: EngineStatus) => void;
  setProgress: (payload: EventPayloads["clips:progress"]) => void;
  refreshClips: () => Promise<void>;
  importPaths: (paths: string[]) => Promise<void>;
  removeClip: (id: string) => Promise<void>;
  updateViewer: (patch: Partial<ViewerState>) => void;
  setFrame: (frame: number) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  clips: [],
  selectedId: null,
  settings: null,
  engineStatus: "stopped",
  progress: {},
  importing: 0,
  viewer: {
    frame: 0,
    frameCount: 0,
    playing: false,
    inPoint: 0,
    outPoint: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    mode: "source",
    fit: true,
  },
  setClips: (clips) => {
    const currentId = get().selectedId;
    const selected = currentId ? clips.find((entry) => entry.id === currentId) : null;
    const nextCount = selected?.probe?.frameCount ?? 0;
    const viewer = get().viewer;
    if (selected && nextCount > 0 && nextCount !== viewer.frameCount) {
      const clampedFrame = Math.min(viewer.frame, Math.max(0, nextCount - 1));
      set({
        clips,
        viewer: {
          ...viewer,
          frame: clampedFrame,
          frameCount: nextCount,
          inPoint: 0,
          outPoint: Math.max(0, nextCount - 1),
        },
      });
      return;
    }
    set({ clips });
  },
  setSelected: (id) => {
    const clip = get().clips.find((entry) => entry.id === id);
    const frameCount = clip?.probe?.frameCount ?? 0;
    set({
      selectedId: id,
      viewer: {
        ...get().viewer,
        frame: 0,
        frameCount,
        inPoint: 0,
        outPoint: Math.max(0, frameCount - 1),
        playing: false,
        mode: "source",
        zoom: 1,
        panX: 0,
        panY: 0,
        fit: true,
      },
    });
    if (id) void request("settings:update", { lastClipId: id }).catch(() => undefined);
    if (id) void request("clips:prepare", { id }).catch(() => undefined);
  },
  setSettings: (settings) => set({ settings }),
  setEngineStatus: (engineStatus) => set({ engineStatus }),
  setProgress: ({ clipId, stage, percent, done, error }) =>
    set({ progress: { ...get().progress, [clipId]: { stage, percent, done, error } } }),
  refreshClips: async () => {
    const result = await request("clips:list", {});
    const clips = result.clips as unknown as ClipSummary[];
    get().setClips(clips);
    const current = get().selectedId;
    if (!current || !clips.some((clip) => clip.id === current)) {
      const fallback = get().settings?.lastClipId ?? clips[0]?.id ?? null;
      const target = fallback && clips.some((clip) => clip.id === fallback) ? fallback : (clips[0]?.id ?? null);
      get().setSelected(target);
    }
  },
  importPaths: async (paths) => {
    if (paths.length === 0) return;
    set({ importing: get().importing + paths.length });
    try {
      const result = await request("clips:import", { paths });
      const failed = result.results.filter((entry) => entry.error);
      for (const entry of failed.slice(0, 3)) {
        const name = entry.path.split(/[\\/]/).pop() ?? entry.path;
        toast.error(`${name}: ${entry.error}`);
      }
      if (failed.length > 3) toast.error(`${failed.length - 3} more files could not be imported.`);
      const imported = result.results.length - failed.length;
      if (imported > 0) toast.success(imported === 1 ? "Clip imported." : `${imported} clips imported.`);
      await get().refreshClips();
      const lastImported = [...result.results].reverse().find((entry) => entry.clipId)?.clipId ?? null;
      if (lastImported && get().clips.some((clip) => clip.id === lastImported)) get().setSelected(lastImported);
    } finally {
      set({ importing: Math.max(0, get().importing - paths.length) });
    }
  },
  removeClip: async (id) => {
    await request("clips:remove", { id });
    const settings = get().settings;
    if (settings && settings.refineByClip[id]) {
      const refineByClip = { ...settings.refineByClip };
      delete refineByClip[id];
      set({ settings: { ...settings, refineByClip } });
      void request("settings:update", { refineByClip })
        .then((next) => set({ settings: next }))
        .catch(() => undefined);
    }
    await get().refreshClips();
  },
  updateViewer: (patch) => set({ viewer: { ...get().viewer, ...patch } }),
  setFrame: (frame) => {
    const { viewer } = get();
    const clamped = Math.max(0, Math.min(viewer.frameCount - 1, Math.round(frame)));
    if (clamped === viewer.frame) return;
    set({ viewer: { ...viewer, frame: clamped } });
  },
}));

export const selectSelectedClip = (state: AppState): ClipSummary | null =>
  state.clips.find((clip) => clip.id === state.selectedId) ?? null;
