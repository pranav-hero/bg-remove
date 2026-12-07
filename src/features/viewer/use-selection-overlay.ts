"use client";

import { useCallback, useEffect, useRef } from "react";
import type { BrushStroke, MaskCandidate, PromptBox } from "@shared/selection";
import { engineCall } from "@/lib/engine-port";
import { request } from "@/lib/ipc";
import { extractFramePrompts, getFrameCandidate, useObjectsStore } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { humanError } from "@/lib/errors";
import { toast } from "sonner";
import { drawBoxDraft, drawBrushCursor, drawBrushDraft, drawMaskOverlay, drawPromptPins } from "./mask-overlay";

function reportDecodeFailure(error: unknown): void {
  console.error("mask decode failed", error);
  toast.error(humanError(error));
}

export function useSelectionOverlay(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
  redrawBase: () => { drawWidth: number; drawHeight: number } | null,
) {
  const clip = useAppStore(selectSelectedClip);
  const frame = useAppStore((state) => state.viewer.frame);
  const playing = useAppStore((state) => state.viewer.playing);
  const mode = useAppStore((state) => state.viewer.mode);
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  const tool = useObjectsStore((state) => state.tool);
  const brushSize = useObjectsStore((state) => state.brushSize);
  const objects = useObjectsStore((state) => state.objects);
  const activeObjectId = useObjectsStore((state) => state.activeObjectId);
  const frameMasks = useObjectsStore((state) => state.frameMasks);
  const setEmbeddingStatus = useObjectsStore((state) => state.setEmbeddingStatus);

  const hoverMaskRef = useRef<{ frame: number; candidate: MaskCandidate } | null>(null);
  const boxDraftRef = useRef<PromptBox | null>(null);
  const brushDraftRef = useRef<BrushStroke | null>(null);
  const brushCursorRef = useRef<{ x: number; y: number } | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverEpochRef = useRef(0);
  const prepareEpochRef = useRef(0);

  const renderOverlay = useCallback(() => {
    const dims = redrawBase();
    const canvas = canvasRef.current;
    if (!dims || !canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    if (!clip?.probe) return;

    const soloActive = objects.some((o) => o.solo);
    const isBrush = tool === "brush-add" || tool === "brush-erase";
    if (mode === "mask" || (mode === "source" && isBrush)) {
      const fillAlpha = mode === "mask" ? 0.36 : 0.14;
      for (const obj of objects) {
        if (!obj.visible || (soloActive && !obj.solo)) continue;
        const cand = getFrameCandidate(obj, frame) ?? frameMasks[obj.id] ?? null;
        if (cand) drawMaskOverlay(context, cand, dims.drawWidth, dims.drawHeight, obj.color, fillAlpha, clip.probe.width, clip.probe.height);
      }
    }

    if (hoverMaskRef.current && hoverMaskRef.current.frame === frame) {
      drawMaskOverlay(context, hoverMaskRef.current.candidate, dims.drawWidth, dims.drawHeight, "#ffffff", 0.22, clip.probe.width, clip.probe.height);
    }

    if (mode === "source" || mode === "mask" || isBrush) {
      const activeObj = objects.find((o) => o.id === activeObjectId && o.clipId === clip.id);
      if (activeObj) {
        const framePoints = extractFramePrompts(activeObj, frame).points;
        drawPromptPins(context, framePoints, clip.probe.width, clip.probe.height, dims.drawWidth, dims.drawHeight);
      }
    }

    if (boxDraftRef.current) {
      drawBoxDraft(context, boxDraftRef.current, clip.probe.width, clip.probe.height, dims.drawWidth, dims.drawHeight);
    }
    if (brushDraftRef.current) {
      drawBrushDraft(context, brushDraftRef.current, clip.probe.width, clip.probe.height, dims.drawWidth, dims.drawHeight);
    }
    if (isBrush && brushCursorRef.current) {
      drawBrushCursor(
        context,
        brushCursorRef.current,
        brushSize,
        tool === "brush-add" ? "add" : "erase",
        clip.probe.width,
        clip.probe.height,
        dims.drawWidth,
        dims.drawHeight,
      );
    }
  }, [canvasRef, redrawBase, objects, activeObjectId, frame, clip, frameMasks, mode, tool, brushSize]);

  useEffect(() => {
    renderOverlay();
  }, [renderOverlay]);

  const clipId = clip?.id ?? null;
  const proxyReady = clip?.proxyState === "ready";

  useEffect(() => {
    hoverMaskRef.current = null;
    hoverEpochRef.current += 1;
    prepareEpochRef.current += 1;
    const epoch = prepareEpochRef.current;
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    if (!clipId || !proxyReady || playing) {
      setEmbeddingStatus(null, false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setEmbeddingStatus(null, true);
      void request("seg:prepare", { clipId, frame })
        .then(() => {
          if (!cancelled && prepareEpochRef.current === epoch) setEmbeddingStatus(frame, false);
        })
        .catch(() => {
          if (!cancelled && prepareEpochRef.current === epoch) setEmbeddingStatus(null, false);
        });
    }, 140);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [clipId, proxyReady, playing, frame, setEmbeddingStatus]);

  const toSourcePoint = useCallback(
    (clientX: number, clientY: number, clamp = false): { x: number; y: number } | null => {
      const canvas = canvasRef.current;
      if (!canvas || !clip?.probe) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      if (!clamp && (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom)) {
        return null;
      }
      const x = ((clientX - rect.left) / rect.width) * clip.probe.width;
      const y = ((clientY - rect.top) / rect.height) * clip.probe.height;
      return { x: Math.max(0, Math.min(clip.probe.width, x)), y: Math.max(0, Math.min(clip.probe.height, y)) };
    },
    [canvasRef, clip],
  );

  const runDecodeForObject = useCallback(
    async (objectId: string, kind: "point" | "box" | "brush", payload: unknown, label: number) => {
      if (!clip?.probe) return;
      const probe = clip.probe;
      const state = useObjectsStore.getState();
      const target = state.objects.find((o) => o.id === objectId);
      if (!target || target.locked || target.clipId !== clip.id) return;

      const existing = extractFramePrompts(target, frame);
      const nextPoints =
        kind === "point"
          ? [...existing.points, { ...(payload as { x: number; y: number }), label: label === 0 ? 0 : 1 } as const]
          : existing.points;
      const nextBox = kind === "box" ? (payload as PromptBox) : existing.box;
      const nextStrokes = kind === "brush" ? [...existing.strokes, payload as BrushStroke] : existing.strokes;
      const firstPrompt = target.prompts.length === 0;
      const lastFrame = Math.max(0, useAppStore.getState().viewer.frameCount - 1);
      const nextPromptFrame = target.prompts
        .filter((p) => p.frame > frame)
        .reduce((minF, p) => Math.min(minF, p.frame), lastFrame + 1);
      const invalidateEnd = Math.min(lastFrame, nextPromptFrame - 1);

      if (kind === "brush" && nextPoints.length === 0 && !nextBox) {
        const baseMask = getFrameCandidate(target, frame) ?? state.frameMasks[objectId] ?? undefined;
        const brushed = await engineCall<{ candidate: MaskCandidate }>("seg:brush", {
          clipId: clip.id,
          objectId,
          frame,
          strokes: [payload as BrushStroke],
          baseMask,
          sourceWidth: probe.width,
          sourceHeight: probe.height,
        });
        state.commitPrompt(objectId, { frame, kind, payload, label }, [brushed.candidate], 0);
        if (firstPrompt && useAppStore.getState().viewer.mode === "source") useAppStore.getState().updateViewer({ mode: "mask" });
        if (frame < invalidateEnd) {
          void engineCall("masks:invalidate", { clipId: clip.id, objectId, fromFrame: frame + 1, toFrame: invalidateEnd })
            .then(() => {
              const s = useObjectsStore.getState();
              s.bumpMaskVersion();
              void s.refreshCoverage(clip.id, [objectId]);
            })
            .catch(() => undefined);
        }
        return;
      }

      if (nextPoints.length === 0 && !nextBox) return;
      if (state.embeddingReadyFrame !== frame) {
        await request("seg:prepare", { clipId: clip.id, frame });
        state.setEmbeddingStatus(frame, false);
      }

      const decode = () =>
        engineCall<{ candidates: MaskCandidate[]; bestIndex: number }>("seg:decode", {
          clipId: clip.id,
          objectId,
          frame,
          points: nextPoints,
          box: nextBox,
          strokes: nextStrokes,
          sourceWidth: probe.width,
          sourceHeight: probe.height,
        });
      let decoded: { candidates: MaskCandidate[]; bestIndex: number };
      try {
        decoded = await decode();
      } catch {
        await request("seg:prepare", { clipId: clip.id, frame });
        state.setEmbeddingStatus(frame, false);
        decoded = await decode();
      }
      state.commitPrompt(objectId, { frame, kind, payload, label }, decoded.candidates, decoded.bestIndex);
      if (firstPrompt && useAppStore.getState().viewer.mode === "source") useAppStore.getState().updateViewer({ mode: "mask" });
      if (frame < invalidateEnd) {
        void engineCall("masks:invalidate", { clipId: clip.id, objectId, fromFrame: frame + 1, toFrame: invalidateEnd })
          .then(() => {
            const s = useObjectsStore.getState();
            s.bumpMaskVersion();
            void s.refreshCoverage(clip.id, [objectId]);
          })
          .catch(() => undefined);
      }
    },
    [clip, frame],
  );

  const resolveTarget = useCallback(
    (clipId: string, create: boolean): { id: string | null; locked: string | null } => {
      const state = useObjectsStore.getState();
      const active = state.objects.find((object) => object.id === state.activeObjectId && object.clipId === clipId);
      if (active?.locked) return { id: null, locked: active.name };
      if (active) return { id: active.id, locked: null };
      return { id: create ? state.addObject(clipId, frameCount).id : null, locked: null };
    },
    [frameCount],
  );

  const onPointerMoveSelect = useCallback(
    (clientX: number, clientY: number) => {
      if (!clip?.probe) return;
      const isDragging = Boolean(boxDraftRef.current || brushDraftRef.current);
      const pt = toSourcePoint(clientX, clientY, isDragging);
      if (!pt) {
        let dirty = false;
        if (hoverMaskRef.current) {
          hoverMaskRef.current = null;
          dirty = true;
        }
        if (brushCursorRef.current) {
          brushCursorRef.current = null;
          dirty = true;
        }
        if (dirty) renderOverlay();
        return;
      }
      if (tool === "box" && boxDraftRef.current) {
        boxDraftRef.current = { ...boxDraftRef.current, x2: pt.x, y2: pt.y };
        renderOverlay();
        return;
      }
      if (tool === "brush-add" || tool === "brush-erase") {
        brushCursorRef.current = pt;
        if (brushDraftRef.current) brushDraftRef.current.points.push(pt);
        renderOverlay();
        return;
      }
      if (brushCursorRef.current) brushCursorRef.current = null;
      if (tool !== "select" || playing) return;
      if (useObjectsStore.getState().embeddingReadyFrame !== frame) return;

      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      hoverEpochRef.current += 1;
      const epoch = hoverEpochRef.current;
      const reqFrame = frame;
      const reqClipId = clip.id;
      const sourceWidth = clip.probe.width;
      const sourceHeight = clip.probe.height;

      hoverTimerRef.current = setTimeout(() => {
        void engineCall<{ skipped: boolean; candidate?: MaskCandidate }>("seg:hover", {
          clipId: reqClipId,
          frame: reqFrame,
          x: pt.x,
          y: pt.y,
          sourceWidth,
          sourceHeight,
        })
          .then((res) => {
            if (epoch !== hoverEpochRef.current || useAppStore.getState().viewer.frame !== reqFrame) return;
            hoverMaskRef.current = res.skipped || !res.candidate ? null : { frame: reqFrame, candidate: res.candidate };
            renderOverlay();
          })
          .catch(() => undefined);
      }, 40);
    },
    [clip, frame, playing, tool, toSourcePoint, renderOverlay],
  );

  const onPointerDownSelect = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): boolean => {
      if (!clip?.probe || tool === "hand") return false;
      if (event.button !== 0 && event.button !== 2) return false;
      const point = toSourcePoint(event.clientX, event.clientY, false);
      if (!point) return false;
      const target = resolveTarget(clip.id, tool === "select" || tool === "box");
      if (target.locked) {
        toast.warning(`${target.locked} is locked.`);
        return true;
      }
      if (tool === "box") {
        boxDraftRef.current = { x1: point.x, y1: point.y, x2: point.x, y2: point.y };
        renderOverlay();
        return true;
      }
      if (tool === "brush-add" || tool === "brush-erase") {
        brushCursorRef.current = point;
        brushDraftRef.current = { mode: tool === "brush-add" ? "add" : "erase", radiusPx: brushSize, points: [point] };
        renderOverlay();
        return true;
      }
      if (tool === "select" && target.id) {
        const label = event.altKey || event.button === 2 ? 0 : 1;
        void runDecodeForObject(target.id, "point", point, label).catch(reportDecodeFailure);
        return true;
      }
      return false;
    },
    [clip, tool, toSourcePoint, brushSize, resolveTarget, renderOverlay, runDecodeForObject],
  );

  const onPointerUpSelect = useCallback(() => {
    if (!clip?.probe) return;
    const box = boxDraftRef.current;
    const stroke = brushDraftRef.current;
    if (!box && !stroke) return;
    boxDraftRef.current = null;
    brushDraftRef.current = null;
    renderOverlay();
    const boxReady = box !== null && Math.abs(box.x2 - box.x1) > 4 && Math.abs(box.y2 - box.y1) > 4;
    if (!boxReady && !stroke) return;
    const target = resolveTarget(clip.id, true);
    if (target.locked) {
      toast.warning(`${target.locked} is locked.`);
      return;
    }
    if (!target.id) return;
    if (boxReady && box) void runDecodeForObject(target.id, "box", box, 1).catch(reportDecodeFailure);
    if (stroke) void runDecodeForObject(target.id, "brush", stroke, stroke.mode === "add" ? 1 : 0).catch(reportDecodeFailure);
  }, [clip, resolveTarget, renderOverlay, runDecodeForObject]);

  return { onPointerMoveSelect, onPointerDownSelect, onPointerUpSelect };
}
