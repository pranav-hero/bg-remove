import { contextBridge, ipcRenderer, webUtils } from "electron";
import { eventChannels as eventChannelList, isEventChannel, isRequestChannel, requestChannels as requestChannelList } from "../../shared/channels";

function invoke(channel: string, input: unknown): Promise<unknown> {
  if (!isRequestChannel(channel)) {
    return Promise.reject(new Error(`blocked channel ${channel}`));
  }
  return ipcRenderer.invoke("bg:invoke", channel, input);
}

function subscribe(channel: string, callback: (payload: unknown) => void): () => void {
  if (!isEventChannel(channel)) {
    throw new Error(`blocked event ${channel}`);
  }
  const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
  ipcRenderer.on(`bg:event:${channel}`, listener);
  return () => {
    ipcRenderer.removeListener(`bg:event:${channel}`, listener);
  };
}

ipcRenderer.on("bg:engine-port", (event) => {
  const port = event.ports[0];
  if (!port) return;
  window.postMessage({ type: "bg-engine-port" }, "*", [port]);
});

function pathForFile(file: File): string | null {
  try {
    return webUtils.getPathForFile(file) || null;
  } catch {
    return null;
  }
}

const api = Object.freeze({
  platform: process.platform,
  requestChannels: [...requestChannelList],
  eventChannels: [...eventChannelList],
  invoke,
  subscribe,
  pathForFile,
});

contextBridge.exposeInMainWorld("api", api);

export type PreloadApi = typeof api;
