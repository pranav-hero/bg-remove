import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

const root = mkdtempSync(join(tmpdir(), "bgremover-test-"));

vi.mock("electron", () => ({
  app: { getPath: () => root },
}));

describe("services", () => {
  beforeAll(() => {
    mkdirSync(root, { recursive: true });
  });

  it("recovers from a corrupt settings file and keeps a backup", async () => {
    writeFileSync(join(root, "settings.json"), "{ not json", "utf8");
    const { loadSettings, getSettings } = await import("../../electron/main/services/settings");
    const loaded = await loadSettings();
    expect(loaded.resourceMode).toBe("balanced");
    expect(getSettings().cacheLimitGB).toBe(40);
    const backups = readdirSync(root).filter((name) => name.startsWith("settings.json.corrupt-"));
    expect(backups.length).toBe(1);
    const rewritten = JSON.parse(readFileSync(join(root, "settings.json"), "utf8")) as { version: number };
    expect(rewritten.version).toBe(1);
  });

  it("validates updates and emits changes", async () => {
    const { updateSettings, onSettingsChanged } = await import("../../electron/main/services/settings");
    const seen: number[] = [];
    const off = onSettingsChanged((_settings, revision) => seen.push(revision));
    await updateSettings({ resourceMode: "eco" });
    off();
    expect(seen.length).toBe(1);
    await expect(updateSettings({ cacheLimitGB: 0 })).rejects.toThrow();
  });

  it("rotates the log file at the size cap", async () => {
    const { createLogger, flushLogs } = await import("../../electron/main/services/logger");
    const log = createLogger("test");
    const payload = "x".repeat(512 * 1024);
    for (let index = 0; index < 12; index += 1) log.info("bulk", { payload });
    await flushLogs();
    const files = readdirSync(join(root, "logs"));
    expect(files.some((name) => name === "main.log.1")).toBe(true);
  });

  it("preserves explicit outputPath in readRenderParams", async () => {
    const { readRenderParams } = await import("../../electron/main/services/render-jobs");
    const chosen = join(root, "custom", "result.webm");
    const params = readRenderParams({
      clipId: "clip-1",
      objectIds: ["obj-1"],
      format: "webm",
      outputPath: chosen,
    });
    expect(params.outputPath).toBe(chosen);
  });

  it("validates ProRes 4444, PNG16, ProRes 422 HQ, and H.264 formats accurately", async () => {
    const { isSequenceFormat, readRenderParams } = await import("../../electron/main/services/render-jobs");
    expect(isSequenceFormat("png16")).toBe(true);
    expect(isSequenceFormat("prores4444")).toBe(false);
    expect(isSequenceFormat("webm")).toBe(false);
    expect(isSequenceFormat("h264")).toBe(false);
    for (const fmt of ["prores4444", "webm", "png16", "h264", "prores422hq"] as const) {
      const parsed = readRenderParams({ clipId: "c1", objectIds: ["o1"], format: fmt });
      expect(parsed.format).toBe(fmt);
    }
    expect(() => readRenderParams({ clipId: "c1", objectIds: ["o1"], format: "invalid" })).toThrow();
  });
});
