import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync } from "node:fs";
import { createLogger } from "./logger";

const log = createLogger("db");

const migrations: string[] = [
  `
  CREATE TABLE clips (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime REAL NOT NULL,
    fingerprint TEXT NOT NULL,
    probe TEXT,
    proxy_state TEXT NOT NULL DEFAULT 'none',
    proxy_path TEXT,
    proxy_error TEXT,
    thumbnail_path TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    created TEXT NOT NULL,
    updated TEXT NOT NULL,
    UNIQUE(path, fingerprint)
  );

  CREATE TABLE objects (
    id TEXT PRIMARY KEY,
    clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    ord INTEGER NOT NULL DEFAULT 0,
    locked INTEGER NOT NULL DEFAULT 0,
    visible INTEGER NOT NULL DEFAULT 1,
    params TEXT NOT NULL DEFAULT '{}',
    created TEXT NOT NULL
  );

  CREATE TABLE prompts (
    id TEXT PRIMARY KEY,
    object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    frame INTEGER NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    label INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    created TEXT NOT NULL
  );

  CREATE TABLE tracks (
    object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
    coverage TEXT,
    status TEXT NOT NULL DEFAULT 'none',
    model_id TEXT,
    prompt_hash TEXT,
    updated TEXT NOT NULL
  );

  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    clip_id TEXT REFERENCES clips(id) ON DELETE SET NULL,
    state TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    params TEXT NOT NULL DEFAULT '{}',
    progress REAL NOT NULL DEFAULT 0,
    error TEXT,
    created TEXT NOT NULL,
    started TEXT,
    finished TEXT
  );

  CREATE TABLE outputs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    kind TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    verified INTEGER NOT NULL DEFAULT 0,
    created TEXT NOT NULL
  );

  CREATE INDEX idx_objects_clip ON objects(clip_id);
  CREATE INDEX idx_prompts_object ON prompts(object_id);
  CREATE INDEX idx_jobs_clip ON jobs(clip_id);
  CREATE INDEX idx_jobs_state ON jobs(state);
  CREATE INDEX idx_outputs_job ON outputs(job_id);
  CREATE INDEX idx_clips_path ON clips(path);
  `,
  `
  DROP TABLE IF EXISTS tracks;
  `,
];

let database: DatabaseSync | null = null;

export function openDatabase(file: string): DatabaseSync {
  if (database) return database;
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  migrate(db, file);
  database = db;
  return db;
}

export function getDatabase(): DatabaseSync {
  if (!database) throw new Error("database is not open");
  return database;
}

export function closeDatabase(): void {
  if (!database) return;
  try {
    database.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    log.warn("checkpoint failed");
  }
  database.close();
  database = null;
}

function migrate(db: DatabaseSync, file: string): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  if (current >= migrations.length) return;

  if (current > 0 && existsSync(file)) {
    const backup = `${file}.bak-v${current}`;
    try {
      copyFileSync(file, backup);
    } catch (error) {
      log.error("database backup failed", { reason: String(error) });
      throw error;
    }
  }

  for (let version = current; version < migrations.length; version += 1) {
    const sql = migrations[version];
    if (!sql) continue;
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec("COMMIT");
      log.info("migration applied", { version: version + 1 });
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

export function transaction<T>(work: () => T): T {
  const db = getDatabase();
  db.exec("BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
