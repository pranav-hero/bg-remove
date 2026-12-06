"use client";

import { useCallback, useEffect, useRef } from "react";
import type { BrushStroke, MaskCandidate, PromptBox } from "@shared/selection";
import { engineCall } from "@/lib/engine-port";
import { request } from "@/lib/ipc";
import { extractFramePrompts, useObjectsStore } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { humanError } from "@/lib/errors";
import { toast } from "sonner";
import { drawBoxDraft, drawMaskOverlay } from "./mask-overlay";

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
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  const tool = useObjectsStore((state) => state.tool);
  const brushSize = useObjectsStore((state) => state.brushSize);
  const objects = useObjectsStore((state) => state.objects);
  const frameMasks = useObjectsStore((state) => state.frameMasks);
  const setEmbeddingStatus = useObjectsStore((state) => state.setEmbeddingStatus);

  const hoverMaskRef = useRef<{ frame: number; candidate: MaskCandidate } | null>(null);
  const boxDraftRef = useRef<PromptBox | null>(null);
  const brushDraftRef = useRef<BrushStroke | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverEpochRef = useRef(0);

  const renderOverlay = useCallback(() => {
    const dims = redrawBase();
    const canvas = canvasRef.current;
    if (!dims || !canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    if (!clip?.probe) return;
    const soloActive = objects.some((o) => o.solo);
    for (const obj of objects) {
      if (!obj.visible || (soloActive && !obj.solo)) continue;
      const prompted = obj.prompts.some((prompt) => prompt.frame === frame);
      const cand = prompted
        ? (obj.candidates[obj.candidateIndex] ?? obj.candidates[0] ?? frameMasks[obj.id])
        : (frameMasks[obj.id] ?? null);
      if (cand) drawMaskOverlay(context, cand, dims.drawWidth, dims.drawHeight, obj.color, 0.36, clip.probe.width, clip.probe.height);
    }

    if (hoverMaskRef.current && hoverMaskRef.current.frame === frame) {
      drawMaskOverlay(context, hoverMaskRef.current.candidate, dims.drawWidth, dims.drawHeight, "#ffffff", 0.2, clip.probe.width, clip.probe.height);
    }

    if (boxDraftRef.current && clip?.probe) {
      drawBoxDraft(context, boxDraftRef.current, clip.probe.width, clip.probe.height, dims.drawWidth, dims.drawHeight);
    }
  }, [canvasRef, redrawBase, objects, frame, clip, frameMasks]);

  useEffect(() => {
    renderOverlay();
  }, [renderOverlay]);

  const clipId = clip?.id ?? null;
  const proxyReady = clip?.proxyState === "ready";

  useEffect(() => {
    hoverMaskRef.current = null;
    hoverEpochRef.current += 1;
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    if (!clipId || !proxyReady) {
      setEmbeddingStatus(null, false);
      return;
    }
    let cancelled = false;
    setEmbeddingStatus(null, true);
    void request("seg:prepare", { clipId, frame })
      .then(() => {
        if (!cancelled) setEmbeddingStatus(frame, false);
      })
      .catch(() => {
        if (!cancelled) setEmbeddingStatus(null, false);
      });
    return () => {
      cancelled = true;
    };
  }, [clipId, proxyReady, frame, setEmbeddingStatus]);

  const toSourcePoint = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const canvas = canvasRef.current;
      if (!canvas || !clip?.probe) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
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
      if (state.embeddingReadyFrame !== frame) {
        await request("seg:prepare", { clipId: clip.id, frame });
        state.setEmbeddingStatus(frame, false);
      }
      const existing = extractFramePrompts(target, frame);
      const nextPoints =
        kind === "point"
          ? [...existing.points, { ...(payload as { x: number; y: number }), label: label === 0 ? 0 : 1 } as const]
          : existing.points;
      const nextBox = kind === "box" ? (payload as PromptBox) : existing.box;
      const nextStrokes = kind === "brush" ? [...existing.strokes, payload as BrushStroke] : existing.strokes;
      if (nextPoints.length === 0 && !nextBox) return;

      const decode = () =>
        engineCall<{ candidates: MaskCandidate[]; bestIndex: number }>("seg:decode", {
          clipId: clip.id,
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
      const lastFrame = Math.max(0, useAppStore.getState().viewer.frameCount - 1);
      if (frame < lastFrame) {
        void engineCall("masks:invalidate", { clipId: clip.id, objectId, fromFrame: frame + 1, toFrame: lastFrame })
          .then(() => state.bumpMaskVersion())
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
      const pt = toSourcePoint(clientX, clientY);
      if (!pt) return;
      if (tool === "box" && boxDraftRef.current) {
        boxDraftRef.current = { ...boxDraftRef.current, x2: pt.x, y2: pt.y };
        renderOverlay();
        return;
      }
      if ((tool === "brush-add" || tool === "brush-erase") && brushDraftRef.current) {
        brushDraftRef.current.points.push(pt);
        return;
      }
      if (tool !== "select") return;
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
    [clip, frame, tool, toSourcePoint, renderOverlay],
  );

  const onPointerDownSelect = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): boolean => {
      if (!clip?.probe || tool === "hand") return false;
      if (event.button !== 0 && event.button !== 2) return false;
      const point = toSourcePoint(event.clientX, event.clientY);
      if (!point) return false;
      const target = resolveTarget(clip.id, tool === "select");
      if (target.locked) {
        toast.warning(`${target.locked} is locked.`);
        return true;
      }
      if (tool === "box") {
        boxDraftRef.current = { x1: point.x, y1: point.y, x2: point.x, y2: point.y };
        return true;
      }
      if (tool === "brush-add" || tool === "brush-erase") {
        brushDraftRef.current = { mode: tool === "brush-add" ? "add" : "erase", radiusPx: brushSize, points: [point] };
        return true;
      }
      if (tool === "select" && target.id) {
        const label = event.altKey || event.button === 2 ? 0 : 1;
        void runDecodeForObject(target.id, "point", point, label).catch(reportDecodeFailure);
        return true;
      }
      return false;
    },
    [clip, tool, toSourcePoint, brushSize, resolveTarget, runDecodeForObject],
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
