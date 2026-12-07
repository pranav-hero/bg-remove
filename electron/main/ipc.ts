import { app, BrowserWindow, ipcMain } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import { AppError } from "../../shared/app-error";
import { contracts } from "../../shared/ipc-contracts";
import type { SettingsPatch } from "../../shared/settings";
import { IpcRouter } from "./ipc-router";
import { assertTrustedSender } from "./security";
import { engineSupervisor } from "./services/engine-supervisor";
import { broadcastEvent } from "./services/events";
import { getSettings, onSettingsChanged, updateSettings } from "./services/settings";
import { importPaths, listClips, removeClip, retryProxy } from "./services/clips";
import { getMediaBase } from "./services/media-server";
import { getClip } from "./services/clip-repository";
import { listClipObjects, saveClipObjects } from "./services/object-repository";
import { maskSignature, promptsByFrame } from "./services/object-prompts";
import type { StoredObject } from "./services/object-repository";
import { registerJobRoutes, startJobRuntime } from "./services/job-service";
import { clearCacheScope, measureTotalCache, purgeObjectMasks } from "./services/cache-manager";
import type { CacheScope } from "./services/cache-manager";
import { getPaths } from "./services/paths";
import { dialog, shell } from "electron";

const router = new IpcRouter();

router.register("app:info", contracts["app:info"].input, contracts["app:info"].output, () => ({
  name: app.getName(),
  version: app.getVersion(),
  electron: process.versions.electron ?? "",
  chrome: process.versions.chrome ?? "",
  node: process.versions.node,
  platform: process.platform as "darwin" | "win32" | "linux",
  arch: process.arch,
  isPackaged: app.isPackaged,
}));

router.register("app:ping", contracts["app:ping"].input, contracts["app:ping"].output, (input: { sentAt: number }) => ({
  echoed: input.sentAt,
  now: Date.now(),
}));

router.register("settings:get", contracts["settings:get"].input, contracts["settings:get"].output, () => getSettings());

router.register("settings:update", contracts["settings:update"].input, contracts["settings:update"].output, (input: SettingsPatch) => updateSettings(input));

router.register("engine:start", contracts["engine:start"].input, contracts["engine:start"].output, async () => {
  await engineSupervisor.ensureStarted();
  return { status: engineSupervisor.getStatus() };
});

router.register("engine:status", contracts["engine:status"].input, contracts["engine:status"].output, () => ({
  status: engineSupervisor.getStatus(),
}));

router.register("engine:bench", contracts["engine:bench"].input, contracts["engine:bench"].output, (input: { iterations?: number; bytes?: number }) =>
  engineSupervisor.bench(input.iterations ?? 50, input.bytes ?? 4 * 1024 * 1024),
);

router.register("engine:port", contracts["engine:port"].input, contracts["engine:port"].output, async (_input, event) => {
  await engineSupervisor.ensureStarted();
  engineSupervisor.attachPort(event.sender);
  return { attached: true };
});

router.register("clips:list", contracts["clips:list"].input, contracts["clips:list"].output, () => ({
  clips: listClips(),
  mediaBase: getMediaBase(),
}));

router.register("clips:import", contracts["clips:import"].input, contracts["clips:import"].output, (input: { paths: string[] }) =>
  importPaths(input.paths),
);

router.register("clips:remove", contracts["clips:remove"].input, contracts["clips:remove"].output, async (input: { id: string }) => {
  await removeClip(input.id);
  return { removed: true };
});

router.register("clips:reveal", contracts["clips:reveal"].input, contracts["clips:reveal"].output, (input: { id: string }) => {
  const clip = listClips().find((entry) => entry.id === input.id);
  if (!clip) throw new AppError("E_NOT_FOUND", "clip not found");
  shell.showItemInFolder(clip.path);
  return { revealed: true };
});

router.register("clips:choose", contracts["clips:choose"].input, contracts["clips:choose"].output, async (_input, event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.OpenDialogOptions = {
    title: "Import video clips",
    properties: ["openFile", "multiSelections"],
    filters: [
      {
        name: "Video",
        extensions: ["mp4", "mov", "m4v", "mkv", "avi", "webm", "mxf", "prores", "ts", "mts", "m2ts", "wmv", "flv", "ogv", "3gp", "mpg", "mpeg", "vob"],
      },
    ],
  };
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  return { paths: result.canceled ? [] : result.filePaths };
});

router.register("clips:prepare", contracts["clips:prepare"].input, contracts["clips:prepare"].output, async (input: { id: string }) => {
  await retryProxy(input.id);
  return { started: true };
});

router.register("objects:list", contracts["objects:list"].input, contracts["objects:list"].output, (input: { clipId: string }) => ({
  objects: listClipObjects(input.clipId),
}));

router.register(
  "objects:save",
  contracts["objects:save"].input,
  contracts["objects:save"].output,
  (input: { clipId: string; objects: unknown[] }) => {
    const removed = saveClipObjects(input.clipId, input.objects as StoredObject[]);
    purgeObjectMasks(getPaths().cache, input.clipId, removed);
    return { saved: true };
  },
);

router.register(
  "seg:prepare",
  contracts["seg:prepare"].input,
  contracts["seg:prepare"].output,
  async (input: { clipId: string; frame: number }) => {
    const clip = getClip(input.clipId);
    if (!clip || !clip.proxyPath || !clip.probe) {
      throw new AppError("E_NOT_FOUND", "clip proxy not ready", true);
    }
    await engineSupervisor.ensureStarted();
    const res = (await engineSupervisor.call(
      "seg:prepareFrame",
      {
        clipId: input.clipId,
        proxyPath: clip.proxyPath,
        frame: input.frame,
        fpsNum: clip.probe.fps.num,
        fpsDen: clip.probe.fps.den,
        sourceWidth: clip.probe.width,
        sourceHeight: clip.probe.height,
      },
      60_000,
    )) as { encodeMs: number; cached: boolean };
    return { ready: true, encodeMs: res.encodeMs, cached: res.cached };
  },
);

router.register(
  "track:run",
  contracts["track:run"].input,
  contracts["track:run"].output,
  async (input: { clipId: string; objectId: string; direction: "forward" | "backward" | "both"; anchorFrame: number; minFrame: number; maxFrame: number }) => {
    const clip = getClip(input.clipId);
    if (!clip || !clip.proxyPath || !clip.probe) {
      throw new AppError("E_NOT_FOUND", "clip proxy not ready", true);
    }
    const obj = listClipObjects(input.clipId).find((item) => item.id === input.objectId);
    if (!obj) throw new AppError("E_NOT_FOUND", "object not found");
    const bundle = promptsByFrame(obj);
    const promptFrames = bundle.map(([frame]) => frame).sort((a, b) => a - b);
    let anchorFrame = input.anchorFrame;
    if (promptFrames.length > 0 && !promptFrames.includes(anchorFrame)) {
      anchorFrame =
        input.direction === "backward"
          ? ([...promptFrames].reverse().find((frame) => frame <= input.anchorFrame) ?? promptFrames[0]!)
          : (promptFrames.find((frame) => frame >= input.anchorFrame) ?? promptFrames[promptFrames.length - 1]!);
    }
    await engineSupervisor.ensureStarted();
    const res = (await engineSupervisor.call(
      "track:run",
      {
        clipId: input.clipId,
        objectId: input.objectId,
        proxyPath: clip.proxyPath,
        fpsNum: clip.probe.fps.num,
        fpsDen: clip.probe.fps.den,
        sourceWidth: clip.probe.width,
        sourceHeight: clip.probe.height,
        direction: input.direction,
        anchorFrame,
        minFrame: input.minFrame,
        maxFrame: input.maxFrame,
        promptHash: maskSignature([obj]),
        promptsByFrame: bundle,
      },
      3_600_000,
      (values) => {
        broadcastEvent("engine:event", { method: "track:progress", params: { clipId: input.clipId, objectId: input.objectId, ...values } });
      },
    )) as { frames: number };
    return { frames: res.frames };
  },
);

router.register(
  "track:cancel",
  contracts["track:cancel"].input,
  contracts["track:cancel"].output,
  async (input: { clipId: string; objectId: string }) => {
    await engineSupervisor.ensureStarted();
    await engineSupervisor.call("track:cancel", input, 5000);
    return { canceled: true };
  },
);

router.register(
  "masks:coverage",
  contracts["masks:coverage"].input,
  contracts["masks:coverage"].output,
  async (input: { clipId: string; objectId: string }) => {
    await engineSupervisor.ensureStarted();
    return (await engineSupervisor.call("masks:coverage", input, 10_000)) as { coverage: Array<{ frame: number; state: string }> };
  },
);

router.register("outputs:reveal", contracts["outputs:reveal"].input, contracts["outputs:reveal"].output, (input: { path: string }) => {
  shell.showItemInFolder(input.path);
  return { revealed: true };
});

router.register("files:chooseDir", contracts["files:chooseDir"].input, contracts["files:chooseDir"].output, async (_input, event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.OpenDialogOptions = { title: "Choose folder", properties: ["openDirectory", "createDirectory"] };
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
});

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

let unsubscribeSettings: (() => void) | null = null;

export function installIpc(): void {
  startJobRuntime();
  registerJobRoutes(router);
  if (!unsubscribeSettings) {
    unsubscribeSettings = onSettingsChanged((_settings, revision) => {
      broadcastEvent("app:settings-changed", { revision });
    });
  }
  ipcMain.handle("bg:invoke", async (event: IpcMainInvokeEvent, channel: unknown, input: unknown) => {
    try {
      if (typeof channel !== "string") throw new AppError("E_VALIDATION", "channel must be a string");
      const senderUrl = event.senderFrame?.url ?? "";
      assertTrustedSender(senderUrl);
      return await router.invoke(channel, input, event);
    } catch (error) {
      const envelope = error instanceof AppError
        ? { code: error.code, message: error.message, retryable: error.retryable }
        : { code: "E_UNKNOWN", message: error instanceof Error ? error.message : "blocked", retryable: false };
      return { ok: false, error: envelope };
    }
  });
}
