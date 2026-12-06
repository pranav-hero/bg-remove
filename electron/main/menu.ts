import { Menu, app, shell } from "electron";
import type { BrowserWindow } from "electron";

export function installMenu(isDev: boolean, getWindow: () => BrowserWindow | null): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: process.platform === "darwin" ? app.name : "File",
      submenu: [
        ...(process.platform === "darwin"
          ? ([{ role: "about" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }] as Electron.MenuItemConstructorOptions[])
          : []),
        { role: "close" },
        ...(process.platform === "darwin" ? ([{ role: "quit" }] as Electron.MenuItemConstructorOptions[]) : []),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(isDev
          ? ([
              { type: "separator" },
              {
                label: "Reload",
                accelerator: "CmdOrCtrl+Shift+R",
                click: () => getWindow()?.webContents.reload(),
              },
              {
                label: "Toggle DevTools",
                accelerator: "CmdOrCtrl+Alt+I",
                click: () => getWindow()?.webContents.toggleDevTools(),
              },
            ] as Electron.MenuItemConstructorOptions[])
          : []),
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "front" }],
    },
    {
      role: "help",
      submenu: [
        {
          label: "Open Log Folder",
          click: () => {
            const window = getWindow();
            if (window) void shell.openPath(app.getPath("userData"));
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
