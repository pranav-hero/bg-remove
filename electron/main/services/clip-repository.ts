import { randomUUID } from "node:crypto";
import type { ClipProbe, ClipRecord, ClipStatus, ProxyState } from "../../../shared/clip";
import { getDatabase } from "./db";

interface ClipRow {
  id: string;
  path: string;
  name: string;
  size: number;
  mtime: number;
  fingerprint: string;
  probe: string | null;
  proxy_state: string;
  proxy_path: string | null;
  proxy_error: string | null;
  thumbnail_path: string | null;
  status: string;
  created: string;
  updated: string;
}

function parseProbe(value: string | null): ClipProbe | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as ClipProbe;
  } catch {
    return null;
  }
}

function toClip(row: ClipRow): ClipRecord {
  return {
    id: row.id,
    path: row.path,
    name: row.name,
    size: row.size,
    mtime: row.mtime,
    fingerprint: row.fingerprint,
    probe: parseProbe(row.probe),
    proxyState: row.proxy_state as ProxyState,
    proxyPath: row.proxy_path,
    proxyError: row.proxy_error,
    thumbnailPath: row.thumbnail_path,
    status: row.status as ClipStatus,
    missing: false,
    created: row.created,
    updated: row.updated,
  };
}

export function listClips(): ClipRecord[] {
  const rows = getDatabase().prepare("SELECT * FROM clips ORDER BY created ASC").all() as unknown as ClipRow[];
  return rows.map(toClip);
}

export function getClip(id: string): ClipRecord | null {
  const row = getDatabase().prepare("SELECT * FROM clips WHERE id = ?").get(id) as unknown as ClipRow | undefined;
  return row ? toClip(row) : null;
}

export function findClipByPath(path: string, fingerprint: string): ClipRecord | null {
  const row = getDatabase()
    .prepare("SELECT * FROM clips WHERE path = ? AND fingerprint = ?")
    .get(path, fingerprint) as unknown as ClipRow | undefined;
  return row ? toClip(row) : null;
}

export interface UpsertClipInput {
  path: string;
  name: string;
  size: number;
  mtime: number;
  fingerprint: string;
  probe: ClipProbe | null;
  existingId?: string;
}

export function upsertClip(input: UpsertClipInput): ClipRecord {
  const existing = input.existingId ? getClip(input.existingId) : findClipByPath(input.path, input.fingerprint);
  const now = new Date().toISOString();
  if (existing) {
    getDatabase()
      .prepare("UPDATE clips SET name = ?, size = ?, mtime = ?, fingerprint = ?, probe = ?, updated = ? WHERE id = ?")
      .run(
        input.name,
        input.size,
        input.mtime,
        input.fingerprint,
        input.probe ? JSON.stringify(input.probe) : null,
        now,
        existing.id,
      );
    return {
      ...existing,
      name: input.name,
      size: input.size,
      mtime: input.mtime,
      fingerprint: input.fingerprint,
      probe: input.probe,
      updated: now,
    };
  }

  const id = randomUUID();
  getDatabase()
    .prepare(
      "INSERT INTO clips (id, path, name, size, mtime, fingerprint, probe, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(id, input.path, input.name, input.size, input.mtime, input.fingerprint, input.probe ? JSON.stringify(input.probe) : null, now, now);

  return {
    id,
    path: input.path,
    name: input.name,
    size: input.size,
    mtime: input.mtime,
    fingerprint: input.fingerprint,
    probe: input.probe,
    proxyState: "none",
    proxyPath: null,
    proxyError: null,
    thumbnailPath: null,
    status: "new",
    missing: false,
    created: now,
    updated: now,
  };
}

export interface ClipPatch {
  probe?: ClipProbe | null;
  proxyState?: ProxyState;
  proxyPath?: string | null;
  proxyError?: string | null;
  thumbnailPath?: string | null;
  status?: ClipStatus;
}

export function patchClip(id: string, patch: ClipPatch): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const [key, value] of Object.entries(patch)) {
    const column = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    fields.push(`${column} = ?`);
    if (key === "probe") values.push(value ? JSON.stringify(value) : null);
    else if (typeof value === "boolean") values.push(value ? 1 : 0);
    else values.push(value as string | number | null);
  }
  if (fields.length === 0) return;
  fields.push("updated = ?");
  values.push(new Date().toISOString());
  values.push(id);
  getDatabase()
    .prepare(`UPDATE clips SET ${fields.join(", ")} WHERE id = ?`)
    .run(...values);
}

export function deleteClip(id: string): void {
  getDatabase().prepare("DELETE FROM clips WHERE id = ?").run(id);
}

export function countClips(): number {
  const row = getDatabase().prepare("SELECT COUNT(*) AS count FROM clips").get() as unknown as { count: number };
  return row.count;
}
