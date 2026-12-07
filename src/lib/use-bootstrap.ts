"use client";

import { useEffect, useRef } from "react";
import type { Settings } from "@shared/settings";
import { resetEnginePort } from "./engine-port";
import { request, useIpcEvent } from "./ipc";
import { useAppStore } from "./store";
import { useObjectsStore } from "./objects-store";
import { useRefineStore } from "./refine-store";

export function useBootstrap(): void {
  const setSettings = useAppStore((state) => state.setSettings);
  const setEngineStatus = useAppStore((state) => state.setEngineStatus);
  const setProgress = useAppStore((state) => state.setProgress);
  const refreshClips = useAppStore((state) => state.refreshClips);
  const selectedId = useAppStore((state) => state.selectedId);
  const loadClipObjects = useObjectsStore((state) => state.loadClipObjects);
  const loaded = useRef(false);

  useEffect(() => {
    void loadClipObjects(selectedId).catch(() => undefined);
  }, [selectedId, loadClipObjects]);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void (async () => {
      try {
        const settings = (await request("settings:get", {})) as Settings;
        setSettings(settings);
        useRefineStore.getState().hydrate(settings);
      } catch {
        setSettings(useAppStore.getState().settings as Settings);
      }
      await refreshClips().catch(() => undefined);
      try {
        const status = await request("engine:status", {});
        setEngineStatus(status.status);
      } catch {
        setEngineStatus("stopped");
      }
    })();
  }, [refreshClips, setEngineStatus, setSettings]);

  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useIpcEvent("clips:changed", () => {
    if (refreshTimer.current) return;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      void refreshClips()
        .then(() => {
          const id = useAppStore.getState().selectedId;
          const objectState = useObjectsStore.getState();
          if (id && !objectState.objects.some((object) => object.clipId === id)) {
            void objectState.loadClipObjects(id).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }, 120);
  });
  useIpcEvent("clips:progress", (payload) => setProgress(payload));
  useIpcEvent("engine:status", (payload) => {
    if (payload.status !== "running") resetEnginePort(payload.status);
    setEngineStatus(payload.status);
  });
  useIpcEvent("engine:event", (payload) => {
    if (payload.method !== "track:progress" || !payload.params || typeof payload.params !== "object") return;
    const data = payload.params as {
      clipId?: string;
      objectId?: string;
      completed?: number;
      total?: number;
      etaMs?: number;
      fps?: number;
    };
    if (data.clipId && data.clipId !== useAppStore.getState().selectedId) return;
    if (!data.objectId) return;
    useObjectsStore.getState().setTracking({
      objectId: data.objectId,
      completed: Number(data.completed ?? 0),
      total: Math.max(1, Number(data.total ?? 1)),
      etaMs: Number(data.etaMs ?? 0),
      fps: Number(data.fps ?? 0),
    });
  });
  useIpcEvent("app:settings-changed", () => {
    void request("settings:get", {})
      .then((settings) => {
        const next = settings as Settings;
        setSettings(next);
        useRefineStore.getState().hydrate(next);
      })
      .catch(() => undefined);
  });
}
