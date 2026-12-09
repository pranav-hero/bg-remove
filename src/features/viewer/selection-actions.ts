"use client";

import type { BrushStroke, MaskCandidate, PromptBox, PromptPoint } from "@shared/selection";
import { engineCall } from "@/lib/engine-port";
import { invalidateSurroundingFrames } from "@/lib/objects-helpers";
import { extractFramePrompts, getFrameCandidate, useObjectsStore } from "@/lib/objects-store";
import type { StoredPromptEntry } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import type { DraftStroke } from "./overlay-draw";

export function schedulePostEdit(clipId: string, objectId: string, targetFrame: number, frameCount: number): void {
  const obj = useObjectsStore.getState().objects.find((item) => item.id === objectId);
  if (!obj) return;
  void invalidateSurroundingFrames(clipId, obj, targetFrame, frameCount).then(() => {
    const state = useObjectsStore.getState();
    state.bumpMaskVersion();
    void state.refreshCoverage(clipId, [objectId]);
  });
}

export async function decodeSelectionPrompt(
  objectId: string,
  targetFrame: number,
  point: PromptPoint | null,
  box: PromptBox | null,
): Promise<void> {
  const activeClip = selectSelectedClip(useAppStore.getState());
  const frameCount = useAppStore.getState().viewer.frameCount;
  if (!activeClip?.probe) return;
  const latest = useObjectsStore.getState().objects.find((o) => o.id === objectId);
  if (!latest) return;
  const existing = extractFramePrompts(latest, targetFrame);
  if (point && existing.points.some((item) => item.label === point.label && Math.hypot(item.x - point.x, item.y - point.y) < 3)) return;
  const nextPoints = point ? [...existing.points, point] : existing.points;
  const nextBox = box ?? existing.box;
  const hasMask = Boolean(getFrameCandidate(latest, targetFrame) ?? useObjectsStore.getState().frameMasks[objectId]);
  const seedFromExisting = Boolean(point && point.label === 0 && !nextBox && !nextPoints.some((pt) => pt.label === 1) && hasMask);
  const decoded = await engineCall<{ candidates: MaskCandidate[]; bestIndex: number; seededPoints?: PromptPoint[] }>("seg:decode", {
    clipId: activeClip.id,
    objectId,
    frame: targetFrame,
    points: nextPoints,
    box: nextBox,
    strokes: existing.strokes,
    sourceWidth: activeClip.probe.width,
    sourceHeight: activeClip.probe.height,
    fpsNum: activeClip.probe.fps.num,
    fpsDen: activeClip.probe.fps.den,
    seedFromExisting,
  });
  const entries: Array<Omit<StoredPromptEntry, "seq">> = [
    ...(decoded.seededPoints ?? []).map((seeded) => ({ frame: targetFrame, kind: "point" as const, payload: { x: seeded.x, y: seeded.y }, label: seeded.label })),
  ];
  if (point) entries.push({ frame: targetFrame, kind: "point", payload: { x: point.x, y: point.y }, label: point.label });
  else if (box) entries.push({ frame: targetFrame, kind: "box", payload: box, label: 1 });
  useObjectsStore.getState().commitPrompts(objectId, entries, decoded.candidates, decoded.bestIndex, { ...(box ? { replaceKinds: ["box"] } : {}) });
  useAppStore.getState().updateViewer({ mode: "cutout" });
  schedulePostEdit(activeClip.id, objectId, targetFrame, frameCount);
}

export async function applyBrushPrompt(objectId: string, targetFrame: number, stroke: DraftStroke): Promise<void> {
  const activeClip = selectSelectedClip(useAppStore.getState());
  const frameCount = useAppStore.getState().viewer.frameCount;
  if (!activeClip?.probe || stroke.points.length === 0) return;
  const latest = useObjectsStore.getState().objects.find((o) => o.id === objectId);
  if (!latest) return;
  const newStroke: BrushStroke = { mode: stroke.mode, radiusPx: stroke.radiusPx, points: stroke.points };
  const existing = extractFramePrompts(latest, targetFrame);
  const baseMask = getFrameCandidate(latest, targetFrame) ?? useObjectsStore.getState().frameMasks[objectId] ?? null;
  const res = await engineCall<{ candidate: MaskCandidate }>("seg:brush", {
    clipId: activeClip.id,
    objectId,
    frame: targetFrame,
    strokes: [...existing.strokes, newStroke],
    newStroke,
    baseMask,
    sourceWidth: activeClip.probe.width,
    sourceHeight: activeClip.probe.height,
  });
  useObjectsStore.getState().commitPrompts(objectId, [{ frame: targetFrame, kind: "brush", payload: newStroke, label: stroke.mode === "add" ? 1 : 0 }], [res.candidate], 0);
  useAppStore.getState().updateViewer({ mode: "cutout" });
  schedulePostEdit(activeClip.id, objectId, targetFrame, frameCount);
}
