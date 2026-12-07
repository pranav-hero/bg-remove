import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "../../../shared/app-error";

export type CacheScope = "all" | "proxies" | "thumbs" | "masks" | "alpha";

export interface CacheStats {
  totalBytes: number;
  proxiesBytes: number;
  thumbsBytes: number;
  masksBytes: number;
  alphaBytes: number;
}

function dirSize(target: string): number {
  if (!existsSync(target)) return 0;
  let total = 0;
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const full = join(target, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else if (entry.isFile()) total += statSync(full).size;
  }
  return total;
}

export function measureClipCache(cacheRoot: string, clipId: string): { proxyBytes: number; thumbBytes: number; maskBytes: number; totalBytes: number } {
  const proxyFile = join(cacheRoot, "proxies", `${clipId}.mp4`);
  const thumbFile = join(cacheRoot, "thumbs", `${clipId}.jpg`);
  const maskDir = join(cacheRoot, "masks", clipId);
  const proxyBytes = existsSync(proxyFile) ? statSync(proxyFile).size : 0;
  const thumbBytes = existsSync(thumbFile) ? statSync(thumbFile).size : 0;
  const maskBytes = dirSize(maskDir);
  return { proxyBytes, thumbBytes, maskBytes, totalBytes: proxyBytes + thumbBytes + maskBytes };
}

export function measureTotalCache(cacheRoot: string): CacheStats {
  const proxiesBytes = dirSize(join(cacheRoot, "proxies"));
  const thumbsBytes = dirSize(join(cacheRoot, "thumbs"));
  const masksBytes = dirSize(join(cacheRoot, "masks"));
  const alphaBytes = dirSize(join(cacheRoot, "alpha"));
  return {
    totalBytes: proxiesBytes + thumbsBytes + masksBytes + alphaBytes,
    proxiesBytes,
    thumbsBytes,
    masksBytes,
    alphaBytes,
  };
}

export function enforceCacheLimit(
  cacheRoot: string,
  limitBytes: number,
  clipsOldestFirst: string[],
  protectedClipIds: Set<string>,
): { freedBytes: number; evictedMasksWarning: boolean; evictedClipIds: string[] } {
  let stats = measureTotalCache(cacheRoot);
  let freedBytes = 0;
  let evictedMasksWarning = false;
  const evictedClipIds: string[] = [];

  for (const clipId of clipsOldestFirst) {
    if (stats.totalBytes - freedBytes <= limitBytes) break;
    if (protectedClipIds.has(clipId)) continue;
    for (const file of [join(cacheRoot, "proxies", `${clipId}.mp4`), join(cacheRoot, "thumbs", `${clipId}.jpg`)]) {
      if (existsSync(file)) {
        const bytes = statSync(file).size;
        rmSync(file, { force: true });
        freedBytes += bytes;
        if (!evictedClipIds.includes(clipId)) evictedClipIds.push(clipId);
      }
    }
  }

  if (stats.totalBytes - freedBytes > limitBytes) {
    for (const clipId of clipsOldestFirst) {
      if (stats.totalBytes - freedBytes <= limitBytes) break;
      if (protectedClipIds.has(clipId)) continue;
      const maskDir = join(cacheRoot, "masks", clipId);
      if (existsSync(maskDir)) {
        const bytes = dirSize(maskDir);
        rmSync(maskDir, { recursive: true, force: true });
        freedBytes += bytes;
        evictedMasksWarning = true;
      }
    }
  }

  stats = measureTotalCache(cacheRoot);
  if (stats.totalBytes > limitBytes && existsSync(join(cacheRoot, "alpha"))) {
    rmSync(join(cacheRoot, "alpha"), { recursive: true, force: true });
    evictedMasksWarning = true;
  }

  return { freedBytes, evictedMasksWarning, evictedClipIds };
}

export function sweepOrphanTemps(dirs: string[]): number {
  let removed = 0;
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && (entry.name.includes(".part") || entry.name.includes(".audio-"))) {
        rmSync(full, { force: true });
        removed += 1;
      }
    }
  };
  for (const d of dirs) walk(d);
  return removed;
}

export function purgeObjectMasks(cacheRoot: string, clipId: string, objectIds: string[]): void {
  for (const objectId of objectIds) {
    rmSync(join(cacheRoot, "masks", clipId, objectId), { recursive: true, force: true });
  }
}

export function clearCacheScope(cacheRoot: string, scope: CacheScope): void {
  const scopes: Array<"proxies" | "thumbs" | "masks" | "alpha"> =
    scope === "all" ? ["proxies", "thumbs", "masks", "alpha"] : [scope];
  for (const sub of scopes) {
    rmSync(join(cacheRoot, sub), { recursive: true, force: true });
  }
  if (scope === "masks") {
    rmSync(join(cacheRoot, "alpha"), { recursive: true, force: true });
  }
}

export async function assertFreeDiskSpace(dir: string, requiredBytes: number): Promise<void> {
  const stats = await statfs(dir);
  const avail = Number(stats.bavail) * Number(stats.bsize);
  if (avail < requiredBytes) {
    throw new AppError("E_IO", `insufficient disk space: need ${requiredBytes} bytes, have ${avail}`, false);
  }
}
