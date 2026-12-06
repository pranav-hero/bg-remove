import type { BrowserWindow, Rectangle } from "electron";
import { screen } from "electron";
import type { WindowBounds } from "../../../shared/settings";
import { getSettings, saveWindowBounds } from "./settings";

function isVisibleOnSomeDisplay(bounds: WindowBounds): boolean {
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    const overlapX = Math.max(0, Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x));
    const overlapY = Math.max(0, Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y));
    return overlapX >= 80 && overlapY >= 80;
  });
}

export function restoreWindowBounds(): WindowBounds | null {
  const bounds = getSettings().windowState;
  if (!bounds) return null;
  if (!isVisibleOnSomeDisplay(bounds)) return null;
  return bounds;
}

export function trackWindowState(window: BrowserWindow): void {
  let timer: NodeJS.Timeout | null = null;

  const capture = () => {
    if (window.isDestroyed()) return;
    const isMaximized = window.isMaximized();
    const bounds: Rectangle = isMaximized ? window.getNormalBounds() : window.getBounds();
    return {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: isMaximized,
    };
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const bounds = capture();
      if (bounds) void saveWindowBounds(bounds);
    }, 300);
  };

  window.on("resize", schedule);
  window.on("move", schedule);
  window.on("close", () => {
    if (timer) clearTimeout(timer);
    const bounds = capture();
    if (bounds) void saveWindowBounds(bounds);
  });
}
