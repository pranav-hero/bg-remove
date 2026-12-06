import type { WebContents } from "electron";
import { app, session } from "electron";
import { AppError } from "../../shared/app-error";
import { devOrigin } from "./dev-server";
import { getMediaBase } from "./services/media-server";

function mediaOrigin(): string | null {
  const base = getMediaBase();
  if (!base) return null;
  try {
    return new URL(base).origin;
  } catch {
    return null;
  }
}

function isAllowedUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === "app:") return true;
    if (url.protocol === "blob:" || url.protocol === "data:") return true;
    if (url.origin === mediaOrigin()) return true;
    if (app.isPackaged) return false;
    return url.origin === devOrigin();
  } catch {
    return false;
  }
}

export function hardenWebContents(contents: WebContents, devServerUrl: string): void {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));

  contents.on("will-navigate", (event, url) => {
    const allowed = isAllowedUrl(url) || (devServerUrl !== "" && url.startsWith(devServerUrl));
    if (!allowed) event.preventDefault();
  });

  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
}

export function hardenSession(): void {
  const defaultSession = session.defaultSession;
  defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  defaultSession.setPermissionCheckHandler(() => false);
  defaultSession.on("will-download", (event, item) => {
    event.preventDefault();
    item.cancel();
  });
}

function isDevSocket(url: URL): boolean {
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return false;
  try {
    return `${url.protocol === "wss:" ? "https:" : "http:"}//${url.host}` === devOrigin();
  } catch {
    return false;
  }
}

export function lockNetwork(isDev: boolean): void {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try {
      const url = new URL(details.url);
      allowed =
        url.protocol === "app:" ||
        url.protocol === "blob:" ||
        url.protocol === "data:" ||
        url.origin === mediaOrigin() ||
        (isDev && (url.origin === devOrigin() || isDevSocket(url)));
    } catch {
      allowed = false;
    }
    if (!allowed) process.stderr.write(`blocked network request: ${details.url}\n`);
    callback({ cancel: !allowed });
  });
}

export function assertTrustedSender(rawUrl: string): void {
  if (!isAllowedUrl(rawUrl)) {
    throw new AppError("E_VALIDATION", `untrusted sender: ${rawUrl}`);
  }
}
