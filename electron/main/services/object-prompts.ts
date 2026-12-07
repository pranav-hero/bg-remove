import { createHash } from "node:crypto";
import type { StoredObject } from "./object-repository";

export interface PromptBundle {
  points: Array<{ x: number; y: number; label: 0 | 1 }>;
  box?: { x1: number; y1: number; x2: number; y2: number } | null;
  strokes: Array<{ mode: "add" | "erase"; radiusPx: number; points: Array<{ x: number; y: number }> }>;
}

export type PromptsByFrame = Array<[number, PromptBundle]>;

export function maskSignature(objects: StoredObject[]): string {
  return createHash("sha256")
    .update(JSON.stringify(objects.map((object) => ({ id: object.id, prompts: object.prompts }))))
    .digest("hex")
    .slice(0, 16);
}

export function promptsByFrame(object: StoredObject): PromptsByFrame {
  const byFrame = new Map<number, PromptBundle>();
  for (const prompt of object.prompts) {
    const entry = byFrame.get(prompt.frame) ?? { points: [], box: null, strokes: [] };
    if (prompt.kind === "point") {
      const point = prompt.payload as { x: number; y: number };
      entry.points.push({ x: point.x, y: point.y, label: prompt.label === 0 ? 0 : 1 });
    } else if (prompt.kind === "box") {
      entry.box = prompt.payload as { x1: number; y1: number; x2: number; y2: number };
    } else if (prompt.kind === "brush") {
      entry.strokes.push(prompt.payload as PromptBundle["strokes"][number]);
    }
    byFrame.set(prompt.frame, entry);
  }
  return [...byFrame.entries()];
}
