"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MaskCandidate, PromptBox } from "@shared/selection";
import { toast } from "sonner";
import { engineCall } from "@/lib/engine-port";
import { humanError } from "@/lib/errors";
import { request } from "@/lib/ipc";
import { useObjectsStore } from "@/lib/objects-store";
import type { SceneObject } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import type { DraftStroke } from "./overlay-draw";
import { applyBrushPrompt, decodeSelectionPrompt } from "./selection-actions";

interface DragState {
  pointerId: number;
  button: number;
  altKey: boolean;
  startClientX: number;
  startClientY: number;
  startSrcX: number;
  startSrcY: number;
  kind: "select" | "brush";
  brushMode: "add" | "erase";
}

function ensureTargetObject(clipId: string, frameCount: number): SceneObject | null {
  const state = useObjectsStore.getState();
  const found =
    state.objects.find((object) => object.clipId === clipId && object.id === state.activeObjectId) ??
    state.objects.find((object) => object.clipId === clipId);
  if (found) return found.locked ? null : found;
  return state.addObject(clipId, frameCount);
}

function toSourceCoords(video: HTMLVideoElement, clientX: number, clientY: number, sourceWidth: number, sourceHeight: number) {
  const rect = video.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
  return {
    x: Math.max(0, Math.min(sourceWidth, ((clientX - rect.left) / rect.width) * sourceWidth)),
    y: Math.max(0, Math.min(sourceHeight, ((clientY - rect.top) / rect.height) * sourceHeight)),
  };
}

export function useSelectionOverlay(videoRef: React.RefObject<HTMLVideoElement | null>) {
  const clip = useAppStore(selectSelectedClip);
  const frame = useAppStore((state) => state.viewer.frame);
  const playing = useAppStore((state) => state.viewer.playing);
  const toolMode = useObjectsStore((state) => state.toolMode);
  const draftContextKey = `${clip?.id ?? ""}:${frame}:${toolMode}`;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const dragRef = useRef<DragState | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverEpochRef = useRef(0);
  const [scopedBox, setScopedBox] = useState<{ key: string; value: PromptBox | null }>({ key: "", value: null });
  const [scopedStroke, setScopedStroke] = useState<{ key: string; value: DraftStroke | null }>({ key: "", value: null });
  const draftStrokeRef = useRef<{ key: string; value: DraftStroke | null }>({ key: "", value: null });
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);

  const hasProbe = Boolean(clip?.probe);
  const proxyState = clip?.proxyState;
  const clipId = clip?.id;

  useEffect(() => {
    if (!clipId || !hasProbe || proxyState !== "ready" || playing) return;
    const timer = setTimeout(() => {
      void request("seg:prepare", { clipId, frame }).catch(() => undefined);
    }, 55);
    return () => clearTimeout(timer);
  }, [clipId, hasProbe, proxyState, frame, playing]);

  const enqueueTask = useCallback((fn: () => Promise<void>) => {
    useObjectsStore.getState().setDecodingBusy(true);
    queue.current = queue.current
      .then(async () => {
        try {
          await fn();
        } catch (error) {
          toast.error(humanError(error));
        } finally {
          useObjectsStore.getState().setDecodingBusy(false);
        }
      })
      .catch(() => undefined);
  }, []);

  const onSelectionPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 && event.button !== 2) return;
      const activeClip = selectSelectedClip(useAppStore.getState());
      const video = videoRef.current;
      if (!activeClip?.probe || !video) return;
      if (activeClip.proxyState !== "ready") {
        toast.warning("Wait for the video preview to finish, then select the subject.");
        return;
      }
      const pt = toSourceCoords(video, event.clientX, event.clientY, activeClip.probe.width, activeClip.probe.height);
      if (!pt) return;
      if (useAppStore.getState().viewer.playing) useAppStore.getState().updateViewer({ playing: false });
      hoverEpochRef.current += 1;
      useObjectsStore.getState().setHoverCandidate(null);
      const currentTool = useObjectsStore.getState().toolMode;
      const isBrush = currentTool !== "select";
      const brushMode: "add" | "erase" =
        currentTool === "brush-erase" || (currentTool === "brush-add" && (event.button === 2 || event.altKey)) ? "erase" : "add";
      dragRef.current = {
        pointerId: event.pointerId,
        button: event.button,
        altKey: event.altKey,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startSrcX: pt.x,
        startSrcY: pt.y,
        kind: isBrush ? "brush" : "select",
        brushMode,
      };
      if (isBrush) {
        const stroke: DraftStroke = { mode: brushMode, radiusPx: useObjectsStore.getState().brushSize, points: [pt] };
        draftStrokeRef.current = { key: draftContextKey, value: stroke };
        setScopedStroke({ key: draftContextKey, value: stroke });
      }
      try {
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      } catch {
        return;
      }
    },
    [draftContextKey, videoRef],
  );

  const onSelectionPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const activeClip = selectSelectedClip(useAppStore.getState());
      const video = videoRef.current;
      if (!activeClip?.probe || activeClip.proxyState !== "ready" || !video) {
        setCursor(null);
        return;
      }
      const pt = toSourceCoords(video, event.clientX, event.clientY, activeClip.probe.width, activeClip.probe.height);
      setCursor(pt);
      const drag = dragRef.current;
      if (drag) {
        if (!pt) return;
        if (drag.kind === "brush") {
          const prev = draftStrokeRef.current.key === draftContextKey ? draftStrokeRef.current.value : null;
          if (!prev) return;
          const last = prev.points[prev.points.length - 1];
          if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
            const updated: DraftStroke = { ...prev, points: [...prev.points, pt] };
            draftStrokeRef.current = { key: draftContextKey, value: updated };
            setScopedStroke({ key: draftContextKey, value: updated });
          }
          return;
        }
        if (drag.button === 0 && Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) > 6) {
          setScopedBox({ key: draftContextKey, value: { x1: drag.startSrcX, y1: drag.startSrcY, x2: pt.x, y2: pt.y } });
        }
        return;
      }
      const objState = useObjectsStore.getState();
      if (!pt || objState.toolMode !== "select" || useAppStore.getState().viewer.playing || objState.decodingBusy || objState.autoDetectBusy || objState.trackingBusy) {
        if (objState.hoverCandidate) objState.setHoverCandidate(null);
        return;
      }
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      const targetFrame = useAppStore.getState().viewer.frame;
      const epoch = ++hoverEpochRef.current;
      const srcW = activeClip.probe.width;
      const srcH = activeClip.probe.height;
      hoverTimerRef.current = setTimeout(() => {
        hoverTimerRef.current = null;
        void engineCall<{ skipped: boolean; candidate?: MaskCandidate }>("seg:hover", {
          clipId: activeClip.id,
          frame: targetFrame,
          x: pt.x,
          y: pt.y,
          sourceWidth: srcW,
          sourceHeight: srcH,
        })
          .then((res) => {
            if (hoverEpochRef.current !== epoch || dragRef.current) return;
            if (useObjectsStore.getState().toolMode !== "select" || useAppStore.getState().viewer.frame !== targetFrame) return;
            if (!res.skipped && res.candidate) {
              useObjectsStore.getState().setHoverCandidate({ clipId: activeClip.id, frame: targetFrame, candidate: res.candidate });
            }
          })
          .catch(() => undefined);
      }, 40);
    },
    [draftContextKey, videoRef],
  );

  const onSelectionPointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      try {
        if ((event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) {
          (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
        }
      } catch {
        hoverEpochRef.current += 0;
      }
      const activeClip = selectSelectedClip(useAppStore.getState());
      const video = videoRef.current;
      const stroke = draftStrokeRef.current.key === draftContextKey ? draftStrokeRef.current.value : null;
      draftStrokeRef.current = { key: draftContextKey, value: null };
      setScopedStroke({ key: draftContextKey, value: null });
      setScopedBox({ key: draftContextKey, value: null });
      if (!activeClip?.probe || activeClip.proxyState !== "ready" || !video) return;
      const targetFrame = useAppStore.getState().viewer.frame;
      const target = ensureTargetObject(activeClip.id, useAppStore.getState().viewer.frameCount);
      if (!target) return;
      if (drag.kind === "brush") {
        if (stroke) enqueueTask(() => applyBrushPrompt(target.id, targetFrame, stroke));
        return;
      }
      const pt = toSourceCoords(video, event.clientX, event.clientY, activeClip.probe.width, activeClip.probe.height) ?? { x: drag.startSrcX, y: drag.startSrcY };
      const screenMoved = Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY);
      if (drag.button === 0 && screenMoved > 6 && Math.abs(pt.x - drag.startSrcX) >= 4 && Math.abs(pt.y - drag.startSrcY) >= 4) {
        enqueueTask(() => decodeSelectionPrompt(target.id, targetFrame, null, { x1: drag.startSrcX, y1: drag.startSrcY, x2: pt.x, y2: pt.y }));
        return;
      }
      const label: 0 | 1 = drag.button === 2 || drag.altKey ? 0 : 1;
      enqueueTask(() => decodeSelectionPrompt(target.id, targetFrame, { x: pt.x, y: pt.y, label }, null));
    },
    [draftContextKey, enqueueTask, videoRef],
  );

  const onSelectionPointerLeave = useCallback(() => {
    setCursor(null);
    hoverEpochRef.current += 1;
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    useObjectsStore.getState().setHoverCandidate(null);
  }, []);

  return {
    draftBox: scopedBox.key === draftContextKey ? scopedBox.value : null,
    draftStroke: scopedStroke.key === draftContextKey ? scopedStroke.value : null,
    cursor,
    onSelectionPointerDown,
    onSelectionPointerMove,
    onSelectionPointerUp,
    onSelectionPointerLeave,
  };
}
