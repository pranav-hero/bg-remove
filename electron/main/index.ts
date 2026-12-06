import { app, BrowserWindow, powerMonitor } from "electron";
import { join } from "node:path";
import { setDevServerUrl } from "./dev-server";
import { installIpc } from "./ipc";
import { installMenu } from "./menu";
import { installAppProtocol, loadScriptHashes, registerAppScheme } from "./protocol";
import { hardenSession, lockNetwork } from "./security";
import { initClipStorage } from "./services/clips";
import { closeDatabase, openDatabase } from "./services/db";
import { stopMediaServer } from "./services/media-server";
import { engineSupervisor } from "./services/engine-supervisor";
import { installErrorHandlers } from "./services/errors";
import { createLogger, flushLogs, setLogLevel, startLogMaintenance } from "./services/logger";
import { getPaths, setCacheRoot } from "./services/paths";
import { flushSettings, getSettings, loadSettings, updateSettings } from "./services/settings";
import { onSettingsChanged } from "./services/settings";
import { sweepOrphanTemps } from "./services/cache-manager";
import { runSmoke } from "./smoke";
import { createMainWindow, isDev } from "./window";
import { DEV_SERVER_URL } from "../../shared/constants";

const log = createLogger("main");

setDevServerUrl(process.env.ELECTRON_START_URL ?? DEV_SERVER_URL);
registerAppScheme();

let mainWindow: BrowserWindow | null = null;
const quitHooks: Array<() => Promise<void>> = [];

export function registerQuitHook(hook: () => Promise<void>): void {
  quitHooks.push(hook);
}

function openWindow(): BrowserWindow {
  mainWindow = createMainWindow();
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  return mainWindow;
}

const singleInstance = app.requestSingleInstanceLock();

if (!singleInstance) {
  app.quit();
} else {
  app.setName("BG Remover");

  app.on("second-instance", () => {
    if (!mainWindow) {
      openWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  void app.whenReady().then(async () => {
    setLogLevel(isDev ? "debug" : "info");
    const settings = await loadSettings();
    setCacheRoot(settings.cacheDir);
    openDatabase(getPaths().dbFile);
    await initClipStorage();
    sweepOrphanTemps([
      getPaths().temp,
      join(getPaths().cache, "proxies"),
      join(getPaths().cache, "thumbs"),
      join(getPaths().cache, "masks"),
      join(getPaths().cache, "alpha"),
    ]);
    registerQuitHook(async () => {
      await engineSupervisor.shutdown();
      stopMediaServer();
      closeDatabase();
    });
    startLogMaintenance();
    log.info("app starting", { version: app.getVersion(), paths: getPaths(), mode: settings.resourceMode });
    installErrorHandlers(() => mainWindow);
    hardenSession();
    lockNetwork(isDev);
    installIpc();
    if (!isDev) {
      const exportRoot = join(app.getAppPath(), "out");
      await loadScriptHashes(exportRoot);
      installAppProtocol(exportRoot, false);
    }
    installMenu(isDev, () => mainWindow);
    openWindow();
    if (process.env.BG_SMOKE === "1" && mainWindow) void runSmoke(mainWindow);
    if (!isDev) log.info("window ready");
    let acMode: "eco" | "balanced" | "max" = settings.resourceMode === "eco" ? "balanced" : settings.resourceMode;
    let autoEcoApplied = false;
    onSettingsChanged((next) => {
      setCacheRoot(next.cacheDir);
      engineSupervisor.configure(next.resourceMode);
      if (next.resourceMode !== "eco") acMode = next.resourceMode;
    });

    const syncPowerMode = () => {
      const current = getSettings();
      if (!current.autoEcoOnBattery) return;
      if (powerMonitor.isOnBatteryPower()) {
        if (current.resourceMode !== "eco") {
          autoEcoApplied = true;
          void updateSettings({ resourceMode: "eco" });
        }
        return;
      }
      if (!autoEcoApplied) return;
      autoEcoApplied = false;
      void updateSettings({ resourceMode: acMode });
    };
    powerMonitor.on("on-battery", syncPowerMode);
    powerMonitor.on("on-ac", syncPowerMode);
    syncPowerMode();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) openWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  let quitting = false;

  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    const hooks = quitHooks.splice(0, quitHooks.length);
    void Promise.allSettled([...hooks.map((hook) => hook()), flushSettings(), flushLogs()]).finally(() => app.quit());
  });
}
