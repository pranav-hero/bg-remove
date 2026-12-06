import { randomUUID } from "node:crypto";
import type { JobRecord, JobState, JobType, OutputKind, OutputRecord } from "../../../shared/job";
import { getDatabase } from "./db";

interface JobRow {
  id: string;
  type: string;
  clip_id: string | null;
  state: string;
  priority: number;
  params: string;
  progress: number;
  error: string | null;
  created: string;
  started: string | null;
  finished: string | null;
}

interface OutputRow {
  id: string;
  job_id: string;
  path: string;
  kind: string;
  bytes: number;
  verified: number;
  created: string;
}

function toJob(row: JobRow): JobRecord {
  return {
    id: row.id,
    type: row.type as JobType,
    clipId: row.clip_id,
    state: row.state as JobState,
    priority: row.priority,
    params: JSON.parse(row.params) as Record<string, unknown>,
    progress: row.progress,
    error: row.error,
    created: row.created,
    started: row.started,
    finished: row.finished,
  };
}

function toOutput(row: OutputRow): OutputRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    path: row.path,
    kind: row.kind as OutputKind,
    bytes: row.bytes,
    verified: row.verified === 1,
    created: row.created,
  };
}

export function createJob(type: JobType, clipId: string | null, params: Record<string, unknown>, priority = 0): JobRecord {
  const id = randomUUID();
  const created = new Date().toISOString();
  getDatabase()
    .prepare("INSERT INTO jobs (id, type, clip_id, state, priority, params, created) VALUES (?, ?, ?, 'queued', ?, ?, ?)")
    .run(id, type, clipId, priority, JSON.stringify(params), created);
  return {
    id,
    type,
    clipId,
    state: "queued",
    priority,
    params,
    progress: 0,
    error: null,
    created,
    started: null,
    finished: null,
  };
}

export function getJob(id: string): JobRecord | null {
  const row = getDatabase().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as unknown as JobRow | undefined;
  return row ? toJob(row) : null;
}

export function listJobs(limit = 100): JobRecord[] {
  const rows = getDatabase()
    .prepare("SELECT * FROM jobs ORDER BY created DESC LIMIT ?")
    .all(limit) as unknown as JobRow[];
  return rows.map(toJob);
}

export function listRunnableJobs(): JobRecord[] {
  const rows = getDatabase()
    .prepare("SELECT * FROM jobs WHERE state = 'queued' ORDER BY priority DESC, created ASC")
    .all() as unknown as JobRow[];
  return rows.map(toJob);
}

export function updateJob(
  id: string,
  patch: { state?: JobState; progress?: number; error?: string | null },
): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  if (patch.state) {
    fields.push("state = ?");
    values.push(patch.state);
    if (patch.state === "running") {
      fields.push("started = ?");
      values.push(new Date().toISOString());
    }
    if (patch.state === "done" || patch.state === "failed" || patch.state === "canceled") {
      fields.push("finished = ?");
      values.push(new Date().toISOString());
    }
  }
  if (patch.progress !== undefined) {
    fields.push("progress = ?");
    values.push(patch.progress);
  }
  if (patch.error !== undefined) {
    fields.push("error = ?");
    values.push(patch.error);
  }
  if (fields.length === 0) return;
  values.push(id);
  getDatabase().prepare(`UPDATE jobs SET ${fields.join(", ")} WHERE id = ?`).run(...values);
}

export function markInterruptedJobs(types: JobType[]): void {
  if (types.length === 0) return;
  const placeholders = types.map(() => "?").join(", ");
  getDatabase()
    .prepare(`UPDATE jobs SET state = 'interrupted', error = 'interrupted', finished = ? WHERE state = 'running' AND type IN (${placeholders})`)
    .run(new Date().toISOString(), ...types);
}

export function addOutput(jobId: string, path: string, kind: OutputKind, bytes: number): OutputRecord {
  const id = randomUUID();
  const created = new Date().toISOString();
  getDatabase()
    .prepare("INSERT INTO outputs (id, job_id, path, kind, bytes, created) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, jobId, path, kind, bytes, created);
  return { id, jobId, path, kind, bytes, verified: false, created };
}

export function listAllOutputs(limit = 50): OutputRecord[] {
  const rows = getDatabase()
    .prepare("SELECT * FROM outputs ORDER BY created DESC LIMIT ?")
    .all(limit) as unknown as OutputRow[];
  return rows.map(toOutput);
}

export function listOutputs(jobId: string): OutputRecord[] {
  const rows = getDatabase()
    .prepare("SELECT * FROM outputs WHERE job_id = ? ORDER BY created ASC")
    .all(jobId) as unknown as OutputRow[];
  return rows.map(toOutput);
}

export function verifyOutput(id: string): void {
  getDatabase().prepare("UPDATE outputs SET verified = 1 WHERE id = ?").run(id);
}

export function pendingJobCount(): number {
  const row = getDatabase().prepare("SELECT COUNT(*) AS count FROM jobs WHERE state IN ('queued', 'running')").get() as unknown as {
    count: number;
  };
  return row.count;
}
