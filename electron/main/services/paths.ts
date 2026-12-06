import { app } from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export interface AppPaths {
  root: string;
  db: string;
  cache: string;
  logs: string;
  temp: string;
  settings: string;
  dbFile: string;
}

let cacheRootOverride: string | null = null;

function ensure(path: string): string {
  mkdirSync(path, { recursive: true });
  return path;
}

export function setCacheRoot(path: string | null): void {
  cacheRootOverride = path;
}

export function getPaths(): AppPaths {
  const root = app.getPath("userData");
  const cache = ensure(cacheRootOverride ?? join(root, "cache"));
  return {
    root: ensure(root),
    db: ensure(join(root, "db")),
    cache,
    logs: ensure(join(root, "logs")),
    temp: ensure(join(root, "temp")),
    settings: join(root, "settings.json"),
    dbFile: join(root, "db", "app.db"),
  };
}

export function cacheDir(...parts: string[]): string {
  return ensure(join(getPaths().cache, ...parts));
}
