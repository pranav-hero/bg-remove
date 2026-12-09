"use client";

import { useCallback, useEffect, useRef } from "react";
import type { Rational } from "@shared/clip";
import { useAppStore } from "@/lib/store";
import { seekTimeForFrame } from "./format";

export function useVideoSync(options: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  paintRef: React.RefObject<() => void>;
  fps: Rational | undefined;
  proxyUrl: string | undefined;
  playing: boolean;
  outPoint: number;
  zoom: number;
  panX: number;
  panY: number;
}) {
  const { containerRef, videoRef, paintRef, fps, proxyUrl, playing, outPoint, zoom, panX, panY } = options;
  const updateViewer = useAppStore((state) => state.updateViewer);
  const setFrame = useAppStore((state) => state.setFrame);
  const pendingSeek = useRef<number | null>(null);

  useEffect(() => {
    let lastFrame = useAppStore.getState().viewer.frame;
    const syncSeek = (next: number, isPlaying: boolean) => {
      const video = videoRef.current;
      if (!video || !fps || isPlaying) return;
      const target = seekTimeForFrame(next, fps);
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
  }, [fps, playing, proxyUrl, videoRef]);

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
  }, [videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (playing) void video.play().catch(() => updateViewer({ playing: false }));
    else video.pause();
  }, [playing, updateViewer, videoRef]);

  useEffect(() => {
    if (!playing || !fps) return;
    let raf = 0;
    let vfc = 0;
    const video = videoRef.current as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    }) | null;
    const syncFrame = () => {
      const element = videoRef.current;
      if (!element) return;
      const rate = fps.num / fps.den;
      const index = Math.floor(element.currentTime * rate + 0.0001);
      const limited = Math.min(index, outPoint);
      if (index >= outPoint || element.ended) {
        element.pause();
        updateViewer({ playing: false, frame: outPoint });
        return;
      }
      if (limited !== useAppStore.getState().viewer.frame) setFrame(limited);
      paintRef.current();
    };
    const hasVfc = Boolean(video && typeof video.requestVideoFrameCallback === "function");
    const onVfc = () => {
      syncFrame();
      if (video?.requestVideoFrameCallback) vfc = video.requestVideoFrameCallback(onVfc);
    };
    const onRaf = () => {
      syncFrame();
      raf = requestAnimationFrame(onRaf);
    };
    if (hasVfc && video?.requestVideoFrameCallback) vfc = video.requestVideoFrameCallback(onVfc);
    else raf = requestAnimationFrame(onRaf);
    return () => {
      if (hasVfc && video?.cancelVideoFrameCallback && vfc) video.cancelVideoFrameCallback(vfc);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [playing, outPoint, fps, setFrame, updateViewer, videoRef, paintRef]);

  const layout = useCallback(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;
    const width = video.videoWidth;
    const height = video.videoHeight;
    const rect = container.getBoundingClientRect();
    if (width <= 0 || height <= 0 || rect.width <= 0 || rect.height <= 0) return;
    const scale = Math.min(rect.width / width, rect.height / height) * zoom;
    const drawWidth = width * scale;
    const drawHeight = height * scale;
    video.style.width = `${drawWidth}px`;
    video.style.height = `${drawHeight}px`;
    video.style.left = `${(rect.width - drawWidth) / 2 + panX}px`;
    video.style.top = `${(rect.height - drawHeight) / 2 + panY}px`;
  }, [containerRef, videoRef, zoom, panX, panY]);

  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video || !proxyUrl) return;
    const redraw = () => {
      layout();
      paintRef.current();
    };
    redraw();
    const observer = new ResizeObserver(redraw);
    observer.observe(container);
    video.addEventListener("loadedmetadata", redraw);
    return () => {
      observer.disconnect();
      video.removeEventListener("loadedmetadata", redraw);
    };
  }, [layout, proxyUrl, containerRef, videoRef, paintRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const handler = () => paintRef.current();
    video.addEventListener("seeked", handler);
    video.addEventListener("loadeddata", handler);
    return () => {
      video.removeEventListener("seeked", handler);
      video.removeEventListener("loadeddata", handler);
    };
  }, [proxyUrl, videoRef, paintRef]);
}
