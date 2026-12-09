import type { BrushStroke, MaskCandidate, PromptBox, PromptPoint } from "@shared/selection";
import { toast } from "sonner";
import { engineCall } from "./engine-port";
import { humanError } from "./errors";
import { request } from "./ipc";

export type SelectionTool = "select" | "brush-add" | "brush-erase";

export interface StoredPromptEntry {
  frame: number;
  kind: "point" | "box" | "brush" | "mask";
  payload: unknown;
  label: number;
  seq: number;
}

export interface FrameCandidateSet {
  candidates: MaskCandidate[];
  candidateIndex: number;
}

export interface SceneObject {
  id: string;
  clipId: string;
  name: string;
  color: string;
  order: number;
  locked: boolean;
  visible: boolean;
  solo: boolean;
  startFrame: number;
  endFrame: number;
  prompts: StoredPromptEntry[];
  candidatesByFrame: Record<number, FrameCandidateSet>;
}

export interface TrackProgressState {
  clipId: string;
  objectId: string;
  frame: number;
  completed: number;
  total: number;
  fps: number;
  etaSec: number;
}

export const OBJECT_PALETTE = ["#38bdf8", "#f472b6", "#4ade80", "#fbbf24", "#a78bfa", "#fb7185", "#2dd4bf", "#f97316"];

export function getFrameCandidate(obj: SceneObject, frame: number): MaskCandidate | null {
  const entry = obj.candidatesByFrame[frame];
  if (!entry) return null;
  return entry.candidates[entry.candidateIndex] ?? entry.candidates[0] ?? null;
}

export function toStoredObjects(objects: SceneObject[], clipId: string): Array<Record<string, unknown>> {
  return objects
    .filter((obj) => obj.clipId === clipId)
    .map((obj, index) => ({
      id: obj.id,
      clipId: obj.clipId,
      name: obj.name,
      color: obj.color,
      order: index,
      locked: obj.locked,
      visible: obj.visible,
      solo: obj.solo,
      startFrame: obj.startFrame,
      endFrame: obj.endFrame,
      prompts: obj.prompts,
    }));
}

export function extractFramePrompts(
  obj: SceneObject,
  frame: number,
): { points: PromptPoint[]; box: PromptBox | null; strokes: BrushStroke[]; hasMaskPrompt: boolean } {
  const points: PromptPoint[] = [];
  let box: PromptBox | null = null;
  const strokes: BrushStroke[] = [];
  let hasMaskPrompt = false;
  for (const entry of obj.prompts) {
    if (entry.frame !== frame) continue;
    if (entry.kind === "point") {
      const pt = entry.payload as { x: number; y: number };
      points.push({ x: pt.x, y: pt.y, label: entry.label === 0 ? 0 : 1 });
    } else if (entry.kind === "box") {
      box = entry.payload as PromptBox;
    } else if (entry.kind === "brush") {
      strokes.push(entry.payload as BrushStroke);
    } else if (entry.kind === "mask") {
      hasMaskPrompt = true;
    }
  }
  return { points, box, strokes, hasMaskPrompt };
}

const pendingSaves = new Map<string, Promise<void>>();
let editEpoch = 0;

export function currentEditEpoch(): number {
  return editEpoch;
}

export function waitPendingSave(clipId: string): Promise<void> {
  return pendingSaves.get(clipId) ?? Promise.resolve();
}

export function saveClipObjectsNow(clipId: string, objects: SceneObject[]): Promise<void> {
  const prev = pendingSaves.get(clipId) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      await request("objects:save", { clipId, objects: toStoredObjects(objects, clipId) });
    });
  pendingSaves.set(clipId, next);
  return next;
}

export function persistClipObjects(clipId: string, objects: SceneObject[]): void {
  editEpoch += 1;
  void saveClipObjectsNow(clipId, objects).catch((error: unknown) => toast.error(humanError(error)));
}

export async function invalidateSurroundingFrames(
  clipId: string,
  object: SceneObject,
  frame: number,
  frameCount: number,
): Promise<void> {
  const lastFrame = Math.max(0, frameCount - 1);
  const prevPrompt = object.prompts.filter((p) => p.frame < frame).reduce((m, p) => Math.max(m, p.frame), -1);
  const nextPrompt = object.prompts.filter((p) => p.frame > frame).reduce((m, p) => Math.min(m, p.frame), lastFrame + 1);
  if (prevPrompt + 1 <= frame - 1) {
    await engineCall("masks:invalidate", {
      clipId,
      objectId: object.id,
      fromFrame: prevPrompt + 1,
      toFrame: frame - 1,
    }).catch(() => undefined);
  }
  if (frame + 1 <= nextPrompt - 1) {
    await engineCall("masks:invalidate", {
      clipId,
      objectId: object.id,
      fromFrame: frame + 1,
      toFrame: nextPrompt - 1,
    }).catch(() => undefined);
  }
}

export async function redecodeAfterUndo(
  clipId: string,
  object: SceneObject,
  frame: number,
  width: number,
  height: number,
  fpsNum: number,
  fpsDen: number,
): Promise<{ candidates: MaskCandidate[]; bestIndex: number; activeMask: MaskCandidate | null }> {
  const extracted = extractFramePrompts(object, frame);
  if (extracted.points.length > 0 || extracted.box) {
    const decoded = await engineCall<{ candidates: MaskCandidate[]; bestIndex: number }>("seg:decode", {
      clipId,
      objectId: object.id,
      frame,
      points: extracted.points,
      box: extracted.box,
      strokes: extracted.strokes,
      sourceWidth: width,
      sourceHeight: height,
      fpsNum,
      fpsDen,
    });
    return {
      candidates: decoded.candidates,
      bestIndex: decoded.bestIndex,
      activeMask: decoded.candidates[decoded.bestIndex] ?? decoded.candidates[0] ?? null,
    };
  }
  await engineCall("masks:deleteFrame", { clipId, objectId: object.id, frame }).catch(() => undefined);
  if (extracted.strokes.length > 0) {
    const brushed = await engineCall<{ candidate: MaskCandidate }>("seg:brush", {
      clipId,
      objectId: object.id,
      frame,
      strokes: extracted.strokes,
      sourceWidth: width,
      sourceHeight: height,
    });
    return { candidates: [brushed.candidate], bestIndex: 0, activeMask: brushed.candidate };
  }
  return { candidates: [], bestIndex: 0, activeMask: null };
}
