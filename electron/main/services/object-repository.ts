import { randomUUID } from "node:crypto";
import { getDatabase } from "./db";

export interface StoredObject {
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
  prompts: Array<{
    frame: number;
    kind: "point" | "box" | "brush" | "mask";
    payload: unknown;
    label: number;
    seq: number;
  }>;
}

export function listClipObjects(clipId: string): StoredObject[] {
  const db = getDatabase();
  const rows = db
    .prepare("SELECT id, clip_id, name, color, ord, locked, visible, params FROM objects WHERE clip_id = ? ORDER BY ord ASC")
    .all(clipId) as Array<{
    id: string;
    clip_id: string;
    name: string;
    color: string;
    ord: number;
    locked: number;
    visible: number;
    params: string;
  }>;

  const promptStmt = db.prepare("SELECT frame, kind, payload, label, seq FROM prompts WHERE object_id = ? ORDER BY seq ASC");

  return rows.map((row) => {
    const params = JSON.parse(row.params || "{}") as { solo?: boolean; startFrame?: number; endFrame?: number };
    const promptRows = promptStmt.all(row.id) as Array<{
      frame: number;
      kind: "point" | "box" | "brush" | "mask";
      payload: string;
      label: number;
      seq: number;
    }>;
    return {
      id: row.id,
      clipId: row.clip_id,
      name: row.name,
      color: row.color,
      order: row.ord,
      locked: row.locked === 1,
      visible: row.visible === 1,
      solo: Boolean(params.solo),
      startFrame: params.startFrame ?? 0,
      endFrame: params.endFrame ?? 0,
      prompts: promptRows.map((p) => ({
        frame: p.frame,
        kind: p.kind,
        payload: JSON.parse(p.payload) as unknown,
        label: p.label,
        seq: p.seq,
      })),
    };
  });
}

export function saveClipObjects(clipId: string, objects: StoredObject[]): string[] {
  const db = getDatabase();
  const now = new Date().toISOString();
  const kept = new Set(objects.map((object) => object.id));
  const existing = db.prepare("SELECT id FROM objects WHERE clip_id = ?").all(clipId) as Array<{ id: string }>;
  const removed = existing.map((row) => row.id).filter((id) => !kept.has(id));
  db.exec("BEGIN");
  try {
    const deleteObject = db.prepare("DELETE FROM objects WHERE id = ?");
    const claimObject = db.prepare("DELETE FROM objects WHERE id = ? AND clip_id <> ?");
    const upsertObject = db.prepare(
      `INSERT INTO objects (id, clip_id, name, color, ord, locked, visible, params, created)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET clip_id = excluded.clip_id, name = excluded.name, color = excluded.color,
         ord = excluded.ord, locked = excluded.locked, visible = excluded.visible, params = excluded.params`,
    );
    const clearPrompts = db.prepare("DELETE FROM prompts WHERE object_id = ?");
    const insertPrompt = db.prepare(
      "INSERT INTO prompts (id, object_id, frame, kind, payload, label, seq, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const id of removed) deleteObject.run(id);
    objects.forEach((obj, index) => {
      claimObject.run(obj.id, clipId);
      upsertObject.run(
        obj.id,
        clipId,
        obj.name,
        obj.color,
        index,
        obj.locked ? 1 : 0,
        obj.visible ? 1 : 0,
        JSON.stringify({ solo: obj.solo, startFrame: obj.startFrame, endFrame: obj.endFrame }),
        now,
      );
      clearPrompts.run(obj.id);
      obj.prompts.forEach((prompt, seq) => {
        insertPrompt.run(randomUUID(), obj.id, prompt.frame, prompt.kind, JSON.stringify(prompt.payload), prompt.label, seq, now);
      });
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return removed;
}
