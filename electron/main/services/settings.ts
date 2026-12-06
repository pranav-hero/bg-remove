import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import type { Settings, SettingsPatch, WindowBounds } from "../../../shared/settings";
import { settingsSchema } from "../../../shared/settings";
import { createLogger } from "./logger";
import { getPaths } from "./paths";

const log = createLogger("settings");

type Listener = (settings: Settings, revision: number) => void;

let current: Settings = settingsSchema.parse({});
let revision = 0;
let saveTimer: NodeJS.Timeout | null = null;
const listeners = new Set<Listener>();

function applyMigrations(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const record = raw as Record<string, unknown>;
  const version = typeof record.version === "number" ? record.version : 0;
  if (version < 1) record.version = 1;
  return record;
}

export async function loadSettings(): Promise<Settings> {
  const file = getPaths().settings;
  try {
    const text = await readFile(file, "utf8");
    const parsed = settingsSchema.safeParse(applyMigrations(JSON.parse(text)));
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "invalid settings");
    current = parsed.data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      const backup = `${file}.corrupt-${Date.now()}`;
      await copyFile(file, backup).catch(() => undefined);
      log.warn("settings reset to defaults", { backup, reason: String(error) });
    }
    current = settingsSchema.parse({});
    await persist();
  }
  return current;
}

export function getSettings(): Settings {
  return current;
}

export async function updateSettings(patch: SettingsPatch): Promise<Settings> {
  const merged = settingsSchema.safeParse({ ...current, ...patch });
  if (!merged.success) {
    throw new Error(merged.error.issues[0]?.message ?? "invalid settings");
  }
  current = merged.data;
  revision += 1;
  scheduleSave();
  for (const listener of listeners) listener(current, revision);
  return current;
}

export function onSettingsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function persist(): Promise<void> {
  const file = getPaths().settings;
  const temp = `${file}.tmp`;
  await writeFile(temp, JSON.stringify(current, null, 2), "utf8");
  await rename(temp, file);
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void persist().catch((error: unknown) => log.error("settings save failed", { reason: String(error) }));
  }, 400);
}

export async function flushSettings(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  await persist().catch(() => undefined);
}

export async function saveWindowBounds(bounds: WindowBounds | null): Promise<void> {
  await updateSettings({ windowState: bounds });
}
