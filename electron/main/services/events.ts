import { BrowserWindow } from "electron";
import type { EventChannel } from "../../../shared/channels";
import type { EventPayloads } from "../../../shared/ipc-contracts";

export function broadcastEvent<C extends EventChannel>(channel: C, payload: EventPayloads[C]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(`bg:event:${channel}`, payload);
  }
}
