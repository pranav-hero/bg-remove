import { app } from "electron";
import { join } from "node:path";
import type { EngineInitConfig } from "../../../shared/engine-protocol";
import { getPaths } from "./paths";
import { getSettings } from "./settings";

export function engineInitConfig(): EngineInitConfig {
  const paths = getPaths();
  const settings = getSettings();
  return {
    paths: {
      cache: paths.cache,
      temp: paths.temp,
      logs: paths.logs,
      binDir: app.isPackaged ? join(process.resourcesPath, "bin") : join(app.getAppPath(), "resources", "bin"),
      modelsDir: app.isPackaged ? join(process.resourcesPath, "models") : join(app.getAppPath(), "resources", "models"),
    },
    logLevel: process.env.NODE_ENV === "production" ? "info" : "debug",
    resourceMode: settings.resourceMode,
    priority: settings.resourceMode === "eco" ? "low" : settings.resourceMode === "max" ? "normal" : "below-normal",
  };
}
