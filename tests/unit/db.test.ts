import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const root = mkdtempSync(join(tmpdir(), "bgremover-db-"));
const file = join(root, "app.db");

vi.mock("electron", () => ({
  app: { getPath: () => root },
}));

describe("database", () => {
  beforeAll(async () => {
    const { openDatabase } = await import("../../electron/main/services/db");
    openDatabase(file);
  });

  afterAll(async () => {
    const { closeDatabase } = await import("../../electron/main/services/db");
    closeDatabase();
  });

  it("creates the current schema", async () => {
    const { getDatabase } = await import("../../electron/main/services/db");
    const row = getDatabase().prepare("PRAGMA user_version").get() as { user_version: number };
    expect(row.user_version).toBe(2);
    const tables = getDatabase()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as unknown as Array<{ name: string }>;
    const names = tables.map((table) => table.name);
    expect(names).toEqual(expect.arrayContaining(["clips", "objects", "prompts", "jobs", "outputs"]));
    expect(names).not.toContain("tracks");
  });

  it("round-trips clips and dedupes by path and fingerprint", async () => {
    const { upsertClip, findClipByPath, listClips, patchClip, getClip } = await import("../../electron/main/services/clip-repository");
    const clip = upsertClip({ path: "C:/media/a.mp4", name: "a.mp4", size: 10, mtime: 1, fingerprint: "abc", probe: null });
    const duplicate = upsertClip({ path: "C:/media/a.mp4", name: "a.mp4", size: 10, mtime: 1, fingerprint: "abc", probe: null });
    expect(duplicate.id).toBe(clip.id);
    expect(findClipByPath("C:/media/a.mp4", "abc")?.id).toBe(clip.id);
    expect(listClips()).toHaveLength(1);
    patchClip(clip.id, { proxyState: "ready", proxyPath: "proxy.mp4", status: "tracked" });
    expect(getClip(clip.id)?.proxyState).toBe("ready");
    expect(getClip(clip.id)?.status).toBe("tracked");
  });

  it("cascades deletes from clip to objects and prompts", async () => {
    const { listClips, deleteClip } = await import("../../electron/main/services/clip-repository");
    const { listClipObjects, saveClipObjects } = await import("../../electron/main/services/object-repository");
    const { getDatabase } = await import("../../electron/main/services/db");
    const clip = listClips()[0];
    if (!clip) throw new Error("missing clip");
    saveClipObjects(clip.id, [
      {
        id: "object-under-test",
        clipId: clip.id,
        name: "Subject",
        color: "#ff0000",
        order: 0,
        locked: false,
        visible: true,
        solo: false,
        startFrame: 0,
        endFrame: 0,
        prompts: [{ frame: 0, kind: "point", payload: { x: 1, y: 2, label: 1 }, label: 1, seq: 0 }],
      },
    ]);
    expect(listClipObjects(clip.id)).toHaveLength(1);
    deleteClip(clip.id);
    expect(listClipObjects(clip.id)).toHaveLength(0);
    const prompts = getDatabase().prepare("SELECT COUNT(*) AS count FROM prompts").get() as { count: number };
    expect(prompts.count).toBe(0);
  });

  it("persists committed data across an abrupt process exit", () => {
    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(file)});
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
      db.prepare("INSERT INTO jobs (id, type, state, priority, params, created) VALUES ('crash-job', 'render', 'queued', 0, '{}', '2026-01-01')").run();
      process.exit(0);
    `;
    const result = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    expect(result.status).toBe(0);
    const check = spawnSync(
      process.execPath,
      [ "-e", `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(file)}); console.log(db.prepare("SELECT COUNT(*) AS c FROM jobs WHERE id = 'crash-job'").get().c); const r = db.prepare("PRAGMA integrity_check").get(); console.log(JSON.stringify(r));`],
      { encoding: "utf8" },
    );
    expect(check.stdout).toContain("1");
    expect(check.stdout).toContain("ok");
  });
});
