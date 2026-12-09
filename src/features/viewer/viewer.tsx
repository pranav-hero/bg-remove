"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { Loader2, Sparkles } from "lucide-react";
import type { BackgroundSource } from "@shared/background";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { extractFramePrompts, getFrameCandidate, useObjectsStore } from "@/lib/objects-store";
import { refineKeyOf, useRefineStore } from "@/lib/refine-store";
import { drawSelectionOverlay } from "./overlay-draw";
import { paintPreview } from "./preview-render";
import { useFrameMasks } from "./use-frame-masks";
import { useRefinePreview } from "./use-refine-preview";
import { useSelectionOverlay } from "./use-selection-overlay";
import { useVideoSync } from "./use-video-sync";
import { ViewerEmptyState } from "./viewer-empty";
import { ViewerHeader } from "./viewer-header";

export function Viewer() {
  const clip = useAppStore(selectSelectedClip);
  const zoom = useAppStore((state) => state.viewer.zoom);
  const panX = useAppStore((state) => state.viewer.panX);
  const panY = useAppStore((state) => state.viewer.panY);
  const mode = useAppStore((state) => state.viewer.mode);
  const frame = useAppStore((state) => state.viewer.frame);
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  const playing = useAppStore((state) => state.viewer.playing);
  const outPoint = useAppStore((state) => state.viewer.outPoint);
  const updateViewer = useAppStore((state) => state.updateViewer);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const paintRef = useRef<() => void>(() => undefined);
  const panRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const objects = useObjectsStore((state) => state.objects);
  const activeObjectId = useObjectsStore((state) => state.activeObjectId);
  const toolMode = useObjectsStore((state) => state.toolMode);
  const brushSize = useObjectsStore((state) => state.brushSize);
  const frameMasks = useObjectsStore((state) => state.frameMasks);
  const maskVersion = useObjectsStore((state) => state.maskVersion);
  const hoverCandidate = useObjectsStore((state) => state.hoverCandidate);
  const trackingBusy = useObjectsStore((state) => state.trackingBusy);
  const trackingProgress = useObjectsStore((state) => state.trackingProgress);
  const trackActiveObject = useObjectsStore((state) => state.trackActiveObject);
  const refineEntry = useRefineStore((state) => state.getForClip(clip?.id ?? null));
  const refined = useRefineStore((state) => state.preview);
  const background = useMemo<BackgroundSource>(() => refineEntry.background, [refineEntry]);
  const refineKey = refineKeyOf(refineEntry.refine);
  const refinedForFrame =
    refined &&
    refined.clipId === clip?.id &&
    refined.frame === frame &&
    refined.maskVersion === maskVersion &&
    refined.refineKey === refineKey
      ? refined
      : null;
  const clipProgress = useAppStore((state) => (clip ? state.progress[clip.id] : undefined));
  const buildingPercent = clipProgress && !clipProgress.done ? Math.round(clipProgress.percent * 100) : null;
  const {
    draftBox,
    draftStroke,
    cursor,
    onSelectionPointerDown,
    onSelectionPointerMove,
    onSelectionPointerUp,
    onSelectionPointerLeave,
  } = useSelectionOverlay(videoRef);
  const resultAvailable = objects.some((object) => object.clipId === clip?.id && object.visible && object.prompts.length > 0);
  const activeObject =
    objects.find((object) => object.id === activeObjectId && object.clipId === clip?.id) ??
    objects.find((object) => object.clipId === clip?.id) ??
    null;

  useFrameMasks();
  useRefinePreview();
  useVideoSync({
    containerRef,
    videoRef,
    paintRef,
    fps: clip?.probe?.fps,
    proxyUrl: clip?.proxyUrl ?? undefined,
    playing,
    outPoint,
    zoom,
    panX,
    panY,
  });

  const visibleMasks = useMemo(
    () =>
      objects.flatMap((object) => {
        if (!object.visible) return [];
        const candidate = getFrameCandidate(object, frame) ?? frameMasks[object.id];
        return candidate ? [{ candidate, color: object.color }] : [];
      }),
    [objects, frame, frameMasks],
  );

  const paint = useCallback(() => {
    const canvas = previewRef.current;
    const overlay = overlayRef.current;
    const video = videoRef.current;
    const container = containerRef.current;
    if (!canvas || !video || !container || !clip?.probe) return;
    if (mode === "source") {
      canvas.style.display = "none";
    } else {
      canvas.style.display = "block";
      paintPreview({
        mode,
        canvas,
        video,
        container,
        zoom,
        panX,
        panY,
        sourceWidth: clip.probe.width,
        sourceHeight: clip.probe.height,
        masks: visibleMasks,
        background,
        refined: refinedForFrame
          ? {
              roi: refinedForFrame.roi,
              alpha: refinedForFrame.alpha,
              rgb: refinedForFrame.rgb,
              spaceWidth: refinedForFrame.spaceWidth,
              spaceHeight: refinedForFrame.spaceHeight,
            }
          : null,
      });
    }
    if (overlay) {
      const promptData = activeObject ? extractFramePrompts(activeObject, frame) : { points: [], box: null, strokes: [], hasMaskPrompt: false };
      const hoverMask =
        !playing && hoverCandidate && hoverCandidate.clipId === clip.id && hoverCandidate.frame === frame ? hoverCandidate.candidate : null;
      drawSelectionOverlay({
        canvas: overlay,
        video,
        container,
        zoom,
        sourceWidth: clip.probe.width,
        sourceHeight: clip.probe.height,
        toolMode,
        brushSize,
        points: promptData.points,
        box: promptData.box,
        draftBox,
        draftStroke,
        hoverMask,
        cursor: playing ? null : cursor,
        showPrompts: !playing,
      });
    }
  }, [
    mode,
    zoom,
    panX,
    panY,
    clip,
    frame,
    visibleMasks,
    background,
    refinedForFrame,
    activeObject,
    playing,
    hoverCandidate,
    toolMode,
    brushSize,
    draftBox,
    draftStroke,
    cursor,
  ]);

  useEffect(() => {
    paintRef.current = paint;
    paint();
  }, [paint]);

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const cursorX = event.clientX - rect.left - rect.width / 2 - panX;
    const cursorY = event.clientY - rect.top - rect.height / 2 - panY;
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
    const nextZoom = Math.min(8, Math.max(0.2, zoom * factor));
    const ratio = nextZoom / zoom;
    updateViewer({ zoom: nextZoom, fit: false, panX: panX - cursorX * (ratio - 1), panY: panY - cursorY * (ratio - 1) });
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button === 1) {
      event.preventDefault();
      panRef.current = { x: event.clientX, y: event.clientY, panX, panY };
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      return;
    }
    onSelectionPointerDown(event);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (pan) {
      updateViewer({ panX: pan.panX + event.clientX - pan.x, panY: pan.panY + event.clientY - pan.y, fit: false });
      return;
    }
    onSelectionPointerMove(event);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (panRef.current && event.button === 1) {
      panRef.current = null;
      return;
    }
    onSelectionPointerUp(event);
  };

  const showTrackHint = Boolean(
    clip?.proxyState === "ready" && mode === "cutout" && !playing && resultAvailable && visibleMasks.length === 0,
  );
  const trackPct = trackingProgress ? Math.round((trackingProgress.completed / trackingProgress.total) * 100) : 0;

  return (
    <div className="bg-background relative flex min-h-0 flex-1 flex-col">
      <ViewerHeader
        clip={clip}
        mode={mode}
        frame={frame}
        frameCount={frameCount}
        zoom={zoom}
        resultAvailable={resultAvailable}
        onMode={(next) => updateViewer({ mode: next })}
        onZoomIn={() => updateViewer({ zoom: Math.min(8, zoom * 1.25), fit: false })}
        onZoomOut={() => updateViewer({ zoom: Math.max(0.2, zoom / 1.25), fit: false })}
        onFit={() => updateViewer({ zoom: 1, panX: 0, panY: 0, fit: true })}
      />
      <div
        ref={containerRef}
        className={cn(
          "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black select-none",
          clip?.proxyUrl ? (toolMode === "select" ? "cursor-crosshair" : "cursor-none") : "cursor-default",
        )}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          panRef.current = null;
          onSelectionPointerLeave();
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        {clip?.proxyUrl ? (
          <>
            <video
              ref={videoRef}
              src={clip.proxyUrl}
              crossOrigin="anonymous"
              className="pointer-events-none absolute will-change-transform"
              style={{ visibility: mode === "source" ? "visible" : "hidden" }}
              playsInline
              muted
              preload="auto"
              draggable={false}
            />
            <canvas ref={previewRef} className="pointer-events-none absolute top-0 left-0 will-change-transform" />
            <canvas ref={overlayRef} className="pointer-events-none absolute top-0 left-0 will-change-transform" />
            {showTrackHint ? (
              <div
                onPointerDown={(event) => event.stopPropagation()}
                onPointerUp={(event) => event.stopPropagation()}
                className="bg-card/90 border-border/80 absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2.5 rounded-full border px-3 py-1.5 text-xs shadow-lg backdrop-blur"
              >
                <span className="text-muted-foreground">Frame not tracked yet</span>
                <Button size="xs" disabled={trackingBusy} onClick={() => clip && void trackActiveObject(clip, frame, "both")}>
                  {trackingBusy ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Sparkles data-icon="inline-start" />}
                  {trackingBusy ? `Tracking ${trackPct}%` : "Track video"}
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <ViewerEmptyState clip={clip} buildingPercent={buildingPercent} />
        )}
      </div>
    </div>
  );
}
