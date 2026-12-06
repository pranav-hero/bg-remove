import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { closeDatabase, openDatabase } from "../../electron/main/services/db";
import { upsertClip } from "../../electron/main/services/clip-repository";
import { listClipObjects, saveClipObjects } from "../../electron/main/services/object-repository";

const dir = mkdtempSync(join(tmpdir(), "bgremover-obj-"));
const dbFile = join(dir, "app.db");

describe("objects persistence", () => {
  afterAll(() => {
    closeDatabase();
    rmSync(dir, { recursive: true, force: true });
  });

  it("persists two objects with positive and negative prompts across DB reopen", () => {
    openDatabase(dbFile);
    const clip = upsertClip({
      path: "/tmp/a.mp4",
      name: "a.mp4",
      size: 100,
      mtime: 1,
      fingerprint: "fp1",
      probe: null,
    });

    saveClipObjects(clip.id, [
      {
        id: "obj-1",
        clipId: clip.id,
        name: "Person",
        color: "#38bdf8",
        order: 0,
        locked: false,
        visible: true,
        solo: false,
        startFrame: 0,
        endFrame: 47,
        prompts: [
          { frame: 0, kind: "point", payload: { x: 500, y: 400 }, label: 1, seq: 0 },
          { frame: 0, kind: "point", payload: { x: 100, y: 100 }, label: 0, seq: 1 },
        ],
      },
      {
        id: "obj-2",
        clipId: clip.id,
        name: "Chair",
        color: "#f472b6",
        order: 1,
        locked: true,
        visible: false,
        solo: false,
        startFrame: 0,
        endFrame: 47,
        prompts: [{ frame: 5, kind: "box", payload: { x1: 10, y1: 10, x2: 200, y2: 200 }, label: 1, seq: 0 }],
      },
    ]);

    closeDatabase();
    openDatabase(dbFile);
    const restored = listClipObjects(clip.id);
    expect(restored.length).toBe(2);
    expect(restored[0]?.name).toBe("Person");
    expect(restored[0]?.prompts.length).toBe(2);
    expect(restored[0]?.prompts[1]?.label).toBe(0);
    expect(restored[1]?.locked).toBe(true);
    expect(restored[1]?.visible).toBe(false);
    expect(restored[1]?.prompts[0]?.kind).toBe("box");
  });
});
