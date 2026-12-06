import type { BrowserWindow } from "electron";
import { app, dialog } from "electron";
import { join } from "node:path";
import { AppError } from "../../../shared/app-error";
import { createLogger } from "./logger";
import { getPaths } from "./paths";

const log = createLogger("errors");

export function installErrorHandlers(getWindow: () => BrowserWindow | null): void {
  const fatal = (error: unknown, origin: string) => {
    const message = error instanceof AppError ? `${error.code}: ${error.message}` : String(error);
    log.error("fatal error", { origin, message });
    const logPath = join(getPaths().logs, "main.log");
    dialog.showErrorBox("BG Remover stopped", `${message}\n\nLog: ${logPath}`);
    app.exit(1);
  };

  process.on("uncaughtException", (error) => {
    log.error("uncaught exception", { message: error.message, stack: error.stack });
  });

  process.on("unhandledRejection", (reason) => {
    log.error("unhandled rejection", { message: String(reason) });
  });

  app.on("render-process-gone", (_event, _contents, details) => {
    log.error("renderer gone", { reason: details.reason, exitCode: details.exitCode });
    if (details.reason === "clean-exit") return;
    const window = getWindow();
    if (window && !window.isDestroyed()) {
      window.webContents.reload();
      return;
    }
    fatal(new Error(`renderer crashed: ${details.reason}`), "render-process-gone");
  });

  app.on("child-process-gone", (_event, details) => {
    log.error("child process gone", { type: details.type, reason: details.reason });
  });
}
