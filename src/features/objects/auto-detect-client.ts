"use client";

import type { MaskCandidate, PromptPoint } from "@shared/selection";
import { toast } from "sonner";
import { engineCall } from "@/lib/engine-port";
import { humanError } from "@/lib/errors";
import { useObjectsStore } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";

export async function runAutoDetectOnCurrentFrame(): Promise<boolean> {
  const appState = useAppStore.getState();
  const clip = selectSelectedClip(appState);
  if (!clip?.probe || clip.proxyState !== "ready") {
    toast.warning("Wait for video preparation before detecting.");
    return false;
  }
  const objStore = useObjectsStore.getState();
  if (objStore.autoDetectBusy) return false;
  const frame = appState.viewer.frame;
  const frameCount = appState.viewer.frameCount;
  const active =
    objStore.objects.find((o) => o.id === objStore.activeObjectId && o.clipId === clip.id) ??
    objStore.objects.find((o) => o.clipId === clip.id) ??
    objStore.addObject(clip.id, frameCount);

  objStore.setAutoDetectBusy(true);
  try {
    const res = await engineCall<{ candidate: MaskCandidate; points?: PromptPoint[]; decodeMs: number }>("seg:autoDetect", {
      clipId: clip.id,
      objectId: active.id,
      frame,
      fpsNum: clip.probe.fps.num,
      fpsDen: clip.probe.fps.den,
      sourceWidth: clip.probe.width,
      sourceHeight: clip.probe.height,
    });
    if (res.candidate.bbox.width <= 0 || res.candidate.bbox.height <= 0) {
      toast.warning("No foreground subject found on this frame. Click or drag a box over the subject instead.");
      return false;
    }
    const latest = useObjectsStore.getState();
    const entries =
      res.points && res.points.length > 0
        ? res.points.map((pt) => ({ frame, kind: "point" as const, payload: { x: pt.x, y: pt.y }, label: pt.label }))
        : [{ frame, kind: "mask" as const, payload: { auto: true }, label: 1 }];
    latest.commitPrompts(active.id, entries, [res.candidate], 0, { replaceFrame: frame });
    useAppStore.getState().updateViewer({ mode: "cutout" });
    const updatedObj = useObjectsStore.getState().objects.find((o) => o.id === active.id);
    const lastFrame = Math.max(0, frameCount - 1);
    const prevPromptFrame = (updatedObj?.prompts ?? []).filter((p) => p.frame < frame).reduce((m, p) => Math.max(m, p.frame), -1);
    const nextPromptFrame = (updatedObj?.prompts ?? [])
      .filter((p) => p.frame > frame)
      .reduce((m, p) => Math.min(m, p.frame), lastFrame + 1);
    if (prevPromptFrame + 1 <= frame - 1) {
      await engineCall("masks:invalidate", {
        clipId: clip.id,
        objectId: active.id,
        fromFrame: prevPromptFrame + 1,
        toFrame: frame - 1,
      }).catch(() => undefined);
    }
    if (frame + 1 <= nextPromptFrame - 1) {
      await engineCall("masks:invalidate", {
        clipId: clip.id,
        objectId: active.id,
        fromFrame: frame + 1,
        toFrame: nextPromptFrame - 1,
      }).catch(() => undefined);
    }
    useObjectsStore.getState().bumpMaskVersion();
    void useObjectsStore.getState().refreshCoverage(clip.id, [active.id]);
    return true;
  } catch (error) {
    toast.error(humanError(error));
    return false;
  } finally {
    useObjectsStore.getState().setAutoDetectBusy(false);
  }
}
