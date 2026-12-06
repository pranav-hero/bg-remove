import { app, BrowserWindow } from "electron";
import { join } from "node:path";
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, WINDOW_BACKGROUND } from "../../shared/constants";
import { getDevServerUrl } from "./dev-server";
import { hardenWebContents } from "./security";
import { restoreWindowBounds, trackWindowState } from "./services/window-state";

export const isDev = !app.isPackaged && process.env.NODE_ENV !== "production";

export function createMainWindow(): BrowserWindow {
  const saved = restoreWindowBounds();
  const window = new BrowserWindow({
    width: saved?.width ?? 1440,
    height: saved?.height ?? 900,
    ...(saved ? { x: saved.x, y: saved.y } : {}),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    backgroundColor: WINDOW_BACKGROUND,
    title: "BG Remover",
    autoHideMenuBar: process.platform !== "darwin",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: isDev || process.env.BG_DEVTOOLS === "1",
    },
  });

  hardenWebContents(window.webContents, getDevServerUrl());
  trackWindowState(window);
  if (saved?.maximized) window.maximize();

  window.once("ready-to-show", () => {
    if (process.env.BG_SMOKE !== "1") window.show();
  });

  window.on("closed", () => {
    window.removeAllListeners();
  });

  if (isDev) {
    void window.loadURL(getDevServerUrl());
    if (process.env.BG_DEVTOOLS === "1") window.webContents.openDevTools({ mode: "detach" });
  } else {
    void window.loadURL("app://bundle/index.html");
  }

  return window;
}
