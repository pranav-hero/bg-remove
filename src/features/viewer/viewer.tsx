"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";
import { useRefineStore } from "@/lib/refine-store";
import type { BackgroundSource } from "@shared/background";
import { SelectionToolbar } from "../objects/tool-bar";
import { layoutCanvasViews } from "./canvas-layout";
import { seekTimeForFrame } from "./format";
import { paintPreview } from "./preview-render";
import { useFrameMasks } from "./use-frame-masks";
import { useSelectionOverlay } from "./use-selection-overlay";
import { ViewerEmptyState, ViewerStatus } from "./viewer-status";
import { ViewerHeader } from "./viewer-header";

export function Viewer() {
  const clip = useAppStore(selectSelectedClip);
  const zoom = useAppStore((state) => state.viewer.zoom);
  const panX = useAppStore((state) => state.viewer.panX);
  const panY = useAppStore((state) => state.viewer.panY);
  const mode = useAppStore((state) => state.viewer.mode);
  const frame = useAppStore((state) => state.viewer.frame);
  const playing = useAppStore((state) => state.viewer.playing);
  const outPoint = useAppStore((state) => state.viewer.outPoint);
  const updateViewer = useAppStore((state) => state.updateViewer);
  const setFrame = useAppStore((state) => state.setFrame);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const paintRef = useRef<() => void>(() => undefined);
  const panRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const [displayRect, setDisplayRect] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const fps = clip?.probe?.fps;
  const objects = useObjectsStore((state) => state.objects);
  const frameMasks = useObjectsStore((state) => state.frameMasks);
  const soloActive = objects.some((object) => object.solo);
  const backgroundEntry = useRefineStore((state) => state.byClip[clip?.id ?? ""]);
  const refined = useRefineStore((state) => state.preview);
  const background = useMemo<BackgroundSource>(() => backgroundEntry?.background ?? { kind: "transparent" }, [backgroundEntry]);
  const refinedForFrame = refined && refined.clipId === clip?.id && refined.frame === frame ? refined : null;
  const clipProgress = useAppStore((state) => (clip ? state.progress[clip.id] : undefined));
  const buildingPercent = clipProgress && !clipProgress.done ? Math.round(clipProgress.percent * 100) : null;

  useFrameMasks();

  useEffect(() => {
    let lastFrame = useAppStore.getState().viewer.frame;
    const syncSeek = (frame: number, isPlaying: boolean) => {
      const video = videoRef.current;
      if (!video || !fps || isPlaying) return;
      const target = seekTimeForFrame(frame, fps);
      if (Math.abs(video.currentTime - target) <= 1 / (fps.num / fps.den) / 4) return;
      if (video.seeking) {
        pendingSeek.current = target;
        return;
      }
      video.currentTime = target;
    };
    syncSeek(lastFrame, playing);
    return useAppStore.subscribe((state) => {
      if (state.viewer.frame !== lastFrame) {
        lastFrame = state.viewer.frame;
        syncSeek(lastFrame, state.viewer.playing);
      }
    });
  }, [fps, playing, clip?.proxyUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onSeeked = () => {
      const target = pendingSeek.current;
      if (target === null) return;
      pendingSeek.current = null;
      if (Math.abs(video.currentTime - target) > 0.001) video.currentTime = target;
    };
    video.addEventListener("seeked", onSeeked);
    return () => video.removeEventListener("seeked", onSeeked);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (playing) {
      void video.play().catch(() => updateViewer({ playing: false }));
    } else {
      video.pause();
    }
  }, [playing, updateViewer]);

  useEffect(() => {
    if (!playing || !fps) return;
    let raf = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video) {
        const rate = fps.num / fps.den;
        const index = Math.floor(video.currentTime * rate + 0.0001);
        const limited = Math.min(index, outPoint);
        if (index >= outPoint || video.ended) {
          video.pause();
          updateViewer({ playing: false, frame: outPoint });
          return;
        }
        if (limited !== useAppStore.getState().viewer.frame) {
          setFrame(limited);
        }
        paintRef.current();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, outPoint, fps, setFrame, updateViewer]);

  const redrawBase = useCallback((): { drawWidth: number; drawHeight: number } | null => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const video = videoRef.current;
    if (!canvas || !container || !video || !clip?.proxyUrl) return null;
    const rect = layoutCanvasViews({ canvas, container, video, zoom, panX, panY });
    if (!rect) return null;
    setDisplayRect((current) =>
      current.x === rect.x && current.y === rect.y && current.width === rect.width && current.height === rect.height
        ? current
        : rect,
    );
    return { drawWidth: rect.width, drawHeight: rect.height };
  }, [zoom, panX, panY, clip?.proxyUrl]);

  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video || !clip?.proxyUrl) return;
    redrawBase();
    paintRef.current();
    const observer = new ResizeObserver(() => {
      redrawBase();
      paintRef.current();
    });
    observer.observe(container);
    const onMeta = () => {
      redrawBase();
      paintRef.current();
    };
    video.addEventListener("loadedmetadata", onMeta);
    return () => {
      observer.disconnect();
      video.removeEventListener("loadedmetadata", onMeta);
    };
  }, [redrawBase, clip?.proxyUrl]);

  const paint = useCallback(() => {
    const canvas = previewRef.current;
    const video = videoRef.current;
    const container = containerRef.current;
    if (!canvas || !video || !container || !clip?.probe) return;
    if (mode === "source") {
      const drawWidth = video.clientWidth;
      const drawHeight = video.clientHeight;
      if (drawWidth <= 0 || drawHeight <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(drawWidth * dpr);
      const targetH = Math.round(drawHeight * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      canvas.style.left = video.style.left;
      canvas.style.top = video.style.top;
      canvas.style.width = video.style.width;
      canvas.style.height = video.style.height;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, drawWidth, drawHeight);
      return;
    }
    const masks = objects.flatMap((object) => {
      if (!object.visible || (soloActive && !object.solo)) return [];
      const candidate = frameMasks[object.id];
      return candidate ? [{ candidate, color: object.color }] : [];
    });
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
      masks,
      background,
      refined: refinedForFrame ? { roi: refinedForFrame.roi, alpha: refinedForFrame.alpha } : null,
    });
  }, [mode, zoom, panX, panY, clip, objects, frameMasks, soloActive, background, refinedForFrame]);

  useEffect(() => {
    paintRef.current = paint;
    paint();
  }, [paint]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const handler = () => paintRef.current();
    video.addEventListener("seeked", handler);
    video.addEventListener("loadeddata", handler);
    video.addEventListener("timeupdate", handler);
    return () => {
      video.removeEventListener("seeked", handler);
      video.removeEventListener("loadeddata", handler);
      video.removeEventListener("timeupdate", handler);
    };
  }, [clip?.proxyUrl]);

  const tool = useObjectsStore((state) => state.tool);
  const { onPointerMoveSelect, onPointerDownSelect, onPointerUpSelect } = useSelectionOverlay(canvasRef, redrawBase);

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const cursorX = event.clientX - rect.left - rect.width / 2 - panX;
    const cursorY = event.clientY - rect.top - rect.height / 2 - panY;
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
    const nextZoom = Math.min(8, Math.max(0.2, zoom * factor));
    const ratio = nextZoom / zoom;
    updateViewer({
      zoom: nextZoom,
      fit: false,
      panX: panX - cursorX * (ratio - 1),
      panY: panY - cursorY * (ratio - 1),
    });
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button === 1 || (event.button === 0 && tool === "hand")) {
      event.preventDefault();
      panRef.current = { x: event.clientX, y: event.clientY, panX, panY };
      (event.target as HTMLElement).setPointerCapture(event.pointerId);
      return;
    }
    if (onPointerDownSelect(event)) {
      event.preventDefault();
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (pan) {
      updateViewer({ panX: pan.panX + event.clientX - pan.x, panY: pan.panY + event.clientY - pan.y, fit: false });
      return;
    }
    onPointerMoveSelect(event.clientX, event.clientY);
  };

  const onPointerUp = () => {
    panRef.current = null;
    onPointerUpSelect();
  };
  return (
    <div className="bg-background relative flex min-h-0 flex-1 flex-col">
      <ViewerHeader
        clip={clip}
        mode={mode}
        zoom={zoom}
        onMode={(next) => updateViewer({ mode: next })}
        onZoomIn={() => updateViewer({ zoom: Math.min(8, zoom * 1.25) })}
        onFit={() => updateViewer({ zoom: 1, panX: 0, panY: 0, fit: true })}
      />
      <SelectionToolbar />
      <div
        ref={containerRef}
        className={cn("relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black", tool === "hand" ? "cursor-grab" : "cursor-crosshair")}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onContextMenu={(event) => event.preventDefault()}
      >
        {clip?.proxyUrl ? (
          <>
            <video
              ref={videoRef}
              src={clip.proxyUrl}
              crossOrigin="anonymous"
              className="absolute will-change-transform"
              style={{ visibility: mode === "source" ? "visible" : "hidden" }}
              playsInline
              muted
              preload="auto"
              draggable={false}
            />
            <canvas ref={previewRef} className="pointer-events-none absolute will-change-transform" />
            <canvas
              ref={canvasRef}
              className="pointer-events-none absolute will-change-transform"
              style={{ visibility: mode === "source" ? "visible" : "hidden" }}
            />
          </>
        ) : (
          <ViewerEmptyState clip={clip} buildingPercent={buildingPercent} />
        )}
      </div>
      <ViewerStatus zoom={zoom} displayRect={displayRect} />
    </div>
  );
}
