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
});
