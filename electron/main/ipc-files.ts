import { app, BrowserWindow, dialog, shell } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../../shared/app-error";
import { contracts } from "../../shared/ipc-contracts";
import type { OutputFormat } from "../../shared/output-naming";
import type { IpcRouter } from "./ipc-router";
import type { CacheScope } from "./services/cache-manager";
import { clearCacheScope, measureTotalCache } from "./services/cache-manager";
import { engineSupervisor } from "./services/engine-supervisor";
import { broadcastEvent } from "./services/events";
import { getPaths } from "./services/paths";
import { exportDirectory, isSequenceFormat } from "./services/render-jobs";
import { getSettings } from "./services/settings";

function resolveBaseExportDir(): string {
  const configured = getSettings().outputDir;
  if (configured && existsSync(configured)) return configured;
  try {
    return app.getPath("videos");
  } catch {
    return app.getPath("desktop");
  }
}

function extensionForFormat(format: string): string {
  if (format === "prores4444" || format === "prores4444xq" || format === "prores422hq" || format === "matte-mov") {
    return "mov";
  }
  if (format === "webm") return "webm";
  return "mp4";
}

export function registerFileAndAppRoutes(router: IpcRouter): void {
  router.register("outputs:reveal", contracts["outputs:reveal"].input, contracts["outputs:reveal"].output, (input: { path: string }) => {
    shell.showItemInFolder(input.path);
    return { revealed: true };
  });

  router.register("outputs:open", contracts["outputs:open"].input, contracts["outputs:open"].output, async (input: { path: string }) => {
    const error = await shell.openPath(input.path);
    if (error) throw new AppError("E_IO", error);
    return { opened: true };
  });

  router.register(
    "files:chooseDir",
    contracts["files:chooseDir"].input,
    contracts["files:chooseDir"].output,
    async (_input, event: IpcMainInvokeEvent) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      const options: Electron.OpenDialogOptions = { title: "Choose folder", properties: ["openDirectory", "createDirectory"] };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
    },
  );

  router.register(
    "files:chooseSavePath",
    contracts["files:chooseSavePath"].input,
    contracts["files:chooseSavePath"].output,
    async (input: { defaultName: string; format: string }, event: IpcMainInvokeEvent) => {
      const cleanName = input.defaultName.replace(/\.[^.]+$/, "");
      const sequence = isSequenceFormat(input.format as OutputFormat);
      const ext = sequence ? "" : extensionForFormat(input.format);
      if (process.env.BG_SMOKE === "1") {
        return { path: join(exportDirectory(), sequence ? cleanName : `${cleanName}.${ext}`) };
      }
      const window = BrowserWindow.fromWebContents(event.sender);
      const baseDir = resolveBaseExportDir();
      if (sequence) {
        const options: Electron.SaveDialogOptions = {
          title: "Export Frame Sequence Folder",
          defaultPath: join(baseDir, cleanName),
        };
        const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) return { path: null };
        return { path: result.filePath };
      }
      const filterName = ext === "webm" ? "WebM Video" : ext === "mov" ? "QuickTime ProRes" : "MP4 Video";
      const options: Electron.SaveDialogOptions = {
        title: "Export Video",
        defaultPath: join(baseDir, `${cleanName}.${ext}`),
        filters: [{ name: filterName, extensions: [ext] }],
      };
      const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return { path: null };
      const chosen = result.filePath.toLowerCase().endsWith(`.${ext}`) ? result.filePath : `${result.filePath}.${ext}`;
      return { path: chosen };
    },
  );

  router.register("cache:stats", contracts["cache:stats"].input, contracts["cache:stats"].output, () =>
    measureTotalCache(getPaths().cache),
  );

  router.register(
    "cache:clear",
    contracts["cache:clear"].input,
    contracts["cache:clear"].output,
    (input: { scope: CacheScope }) => {
      clearCacheScope(getPaths().cache, input.scope);
      broadcastEvent("clips:changed", {});
      return { cleared: true };
    },
  );

  router.register("app:openLogs", contracts["app:openLogs"].input, contracts["app:openLogs"].output, () => {
    void shell.openPath(getPaths().logs);
    return { opened: true };
  });

  router.register("app:diagnostics", contracts["app:diagnostics"].input, contracts["app:diagnostics"].output, () => {
    const report = JSON.stringify(
      {
        app: app.getName(),
        version: app.getVersion(),
        electron: process.versions.electron ?? "",
        chrome: process.versions.chrome ?? "",
        node: process.versions.node,
        platform: process.platform,
        arch: process.arch,
        engineStatus: engineSupervisor.getStatus(),
        resourceMode: getSettings().resourceMode,
      },
      null,
      2,
    );
    return { report };
  });
}
