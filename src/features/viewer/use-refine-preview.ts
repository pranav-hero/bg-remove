"use client";

import { useEffect } from "react";
import { engineCall } from "@/lib/engine-port";
import { getFrameCandidate, useObjectsStore } from "@/lib/objects-store";
import { refineKeyOf, useRefineStore } from "@/lib/refine-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";

export function useRefinePreview(): void {
  const clip = useAppStore(selectSelectedClip);
  const frame = useAppStore((state) => state.viewer.frame);
  const playing = useAppStore((state) => state.viewer.playing);
  const mode = useAppStore((state) => state.viewer.mode);
  const objects = useObjectsStore((state) => state.objects);
  const frameMasks = useObjectsStore((state) => state.frameMasks);
  const maskVersion = useObjectsStore((state) => state.maskVersion);
  const refineEntry = useRefineStore((state) => state.getForClip(clip?.id ?? null));

  useEffect(() => {
    if (mode !== "cutout" || playing || !clip?.probe || clip.proxyState !== "ready") {
      useRefineStore.getState().setPreview(null);
      return;
    }
    const visibleIds = objects
      .filter((o) => o.clipId === clip.id && o.visible && (getFrameCandidate(o, frame) ?? frameMasks[o.id]))
      .map((o) => o.id);
    if (visibleIds.length === 0) {
      useRefineStore.getState().setPreview(null);
      return;
    }
    const currentKey = refineKeyOf(refineEntry.refine);
    const existing = useRefineStore.getState().preview;
    if (existing && (existing.clipId !== clip.id || existing.frame !== frame || existing.maskVersion !== maskVersion || existing.refineKey !== currentKey)) {
      useRefineStore.getState().setPreview(null);
    }
    const epoch = useRefineStore.getState().bumpEpoch();
    const timer = setTimeout(() => {
      const store = useRefineStore.getState();
      store.setPreviewBusy(true);
      void engineCall<{
        skipped: boolean;
        roi?: { x: number; y: number; width: number; height: number };
        alpha?: Float32Array;
        rgb?: Uint8Array;
        spaceWidth?: number;
        spaceHeight?: number;
      }>("refine:previewFrame", {
        clipId: clip.id,
        objectIds: visibleIds,
        frame,
        fpsNum: clip.probe!.fps.num,
        fpsDen: clip.probe!.fps.den,
        sourceWidth: clip.probe!.width,
        sourceHeight: clip.probe!.height,
        refine: refineEntry.refine,
      })
        .then((res) => {
          const current = useRefineStore.getState();
          current.setPreviewBusy(false);
          if (current.previewEpoch !== epoch || res.skipped || !res.roi || !res.alpha) return;
          current.setPreview({
            clipId: clip.id,
            objectId: visibleIds[0]!,
            frame,
            maskVersion,
            refineKey: currentKey,
            roi: res.roi,
            alpha: res.alpha,
            rgb: res.rgb,
            spaceWidth: res.spaceWidth,
            spaceHeight: res.spaceHeight,
          });
        })
        .catch(() => {
          useRefineStore.getState().setPreviewBusy(false);
        });
    }, 60);
    return () => clearTimeout(timer);
  }, [mode, playing, clip, frame, maskVersion, objects, frameMasks, refineEntry.refine]);
}
