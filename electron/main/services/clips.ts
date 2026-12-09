import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { ClipProbe } from "../../../shared/clip";
import type { ClipSummary, ImportResult } from "../../../shared/clip-dto";
import type { ProxyState } from "../../../shared/clip";
import { AppError } from "../../../shared/app-error";
import { deleteClip, listClips as listClipRows, patchClip, upsertClip } from "./clip-repository";
import { createLogger } from "./logger";
import { getMediaBase, mediaUrl, startMediaServer } from "./media-server";
import { cacheDir, getPaths } from "./paths";
import { engineSupervisor } from "./engine-supervisor";
import { broadcastEvent } from "./events";

const log = createLogger("clips");
const proxyJobs = new Set<string>();
const proxyQueue: Array<{ clipId: string; path: string; probe: ClipProbe }> = [];
const MAX_CONCURRENT_PROXIES = 2;
let activeProxies = 0;

export async function initClipStorage(): Promise<string> {
  cacheDir("proxies");
  cacheDir("thumbs");
  repairClipStates();
  return startMediaServer(getPaths().cache);
}

function proxyFileFor(clipId: string): string {
  return join(getPaths().cache, "proxies", `${clipId}.mp4`);
}

function hasUsableProxy(clipId: string): boolean {
  try {
    const stats = statSync(proxyFileFor(clipId));
    return stats.isFile() && stats.size > 0;
  } catch {
    return false;
  }
}

function effectiveProxyState(row: ReturnType<typeof listClipRows>[number]): ProxyState {
  if (row.proxyState === "ready") return hasUsableProxy(row.id) ? "ready" : "none";
  if (row.proxyState === "queued" || row.proxyState === "running") return hasUsableProxy(row.id) ? "ready" : "none";
  return row.proxyState;
}

function repairClipStates(): void {
  for (const row of listClipRows()) {
    const state = effectiveProxyState(row);
    if (state !== row.proxyState) {
      if (state === "ready") patchClip(row.id, { proxyState: "ready", proxyPath: proxyFileFor(row.id), proxyError: null });
      else patchClip(row.id, { proxyState: state, proxyPath: null, proxyError: null });
    }
    if (row.probe?.vfr && row.probe.durationSec > 0) {
      const expected = Math.max(1, Math.round((row.probe.durationSec * row.probe.fps.num) / row.probe.fps.den));
      if (row.probe.frameCount !== expected) {
        patchClip(row.id, { probe: { ...row.probe, frameCount: expected } });
      }
    }
  }
}

function canonicalPath(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

export function fingerprintOf(path: string, size: number, mtime: number): string {
  return createHash("sha256").update(`${canonicalPath(path)}|${size}|${Math.round(mtime * 1000)}`).digest("hex").slice(0, 32);
}

function findExistingClip(path: string): ReturnType<typeof listClipRows>[number] | null {
  const target = canonicalPath(path);
  return listClipRows().find((row) => canonicalPath(row.path) === target) ?? null;
}

export function toSummary(row: ReturnType<typeof listClipRows>[number]): ClipSummary {
  const missing = !existsSync(row.path);
  const proxyState = effectiveProxyState(row);
  const thumbFile = join(getPaths().cache, "thumbs", `${row.id}.jpg`);
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    size: row.size,
    mtime: row.mtime,
    probe: row.probe,
    proxyState,
    proxyUrl: proxyState === "ready" ? mediaUrl("proxies", `${row.id}.mp4`) : null,
    thumbnailUrl: existsSync(thumbFile) ? mediaUrl("thumbs", `${row.id}.jpg`, Math.floor(row.mtime)) : null,
    status: row.status,
    missing,
    error: row.proxyError,
    created: row.created,
  };
}

export function listClips(): ClipSummary[] {
  return listClipRows().map(toSummary);
}

function notifyChanged(): void {
  broadcastEvent("clips:changed", {});
}

function notifyProgress(clipId: string, stage: "probe" | "thumbnail" | "proxy", percent: number, done: boolean, error: string | null): void {
  broadcastEvent("clips:progress", { clipId, stage, percent, done, error });
}

function ensureProxy(clipId: string, path: string, probe: ClipProbe): void {
  if (proxyJobs.has(clipId)) return;
  proxyJobs.add(clipId);
  proxyQueue.push({ clipId, path, probe });
  drainProxyQueue();
}

function drainProxyQueue(): void {
  while (activeProxies < MAX_CONCURRENT_PROXIES && proxyQueue.length > 0) {
    const next = proxyQueue.shift();
    if (!next) return;
    activeProxies += 1;
    void runProxy(next).finally(() => {
      activeProxies -= 1;
      drainProxyQueue();
    });
  }
}

async function runProxy({ clipId, path, probe }: { clipId: string; path: string; probe: ClipProbe }): Promise<void> {
  const target = proxyFileFor(clipId);
  if (hasUsableProxy(clipId)) {
    patchClip(clipId, { proxyState: "ready", proxyPath: target, proxyError: null });
    proxyJobs.delete(clipId);
    notifyChanged();
    return;
  }
  await rm(target, { force: true }).catch(() => undefined);
  try {
    await engineSupervisor.ensureStarted();
    patchClip(clipId, { proxyState: "running", proxyError: null });
    notifyChanged();
    const duration = probe.durationSec || 1;
    const longEdge = Math.max(probe.width, probe.height) > 2048 ? 1280 : 1920;
    const res = (await engineSupervisor.call(
      "media:proxy",
      {
        id: clipId,
        input: path,
        clipId,
        fpsNum: probe.fps.num,
        fpsDen: probe.fps.den,
        longEdge,
      },
      3_600_000,
      (values) => {
        const outTime = Number(values.outTime ?? 0);
        notifyProgress(clipId, "proxy", Math.min(0.99, outTime / duration), false, null);
      },
    )) as { output: string; encoder: string; frameCount?: number };
    if (!hasUsableProxy(clipId)) throw new Error("proxy encoder produced no output");
    const syncedProbe =
      res.frameCount && res.frameCount > 0 && res.frameCount !== probe.frameCount
        ? { ...probe, frameCount: res.frameCount, frameCountExact: true }
        : undefined;
    patchClip(clipId, {
      proxyState: "ready",
      proxyPath: target,
      proxyError: null,
      ...(syncedProbe ? { probe: syncedProbe } : {}),
    });
    notifyProgress(clipId, "proxy", 1, true, null);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error("proxy failed", { clipId, message });
    patchClip(clipId, { proxyState: "failed", proxyError: message });
    notifyProgress(clipId, "proxy", 0, true, message);
  } finally {
    proxyJobs.delete(clipId);
    notifyChanged();
  }
}

const thumbQueue: Array<{ clipId: string; path: string; probe: ClipProbe }> = [];
const MAX_CONCURRENT_THUMBS = 2;
let activeThumbs = 0;

function ensureThumbnail(clipId: string, path: string, probe: ClipProbe): void {
  const output = join(getPaths().cache, "thumbs", `${clipId}.jpg`);
  if (existsSync(output)) return;
  thumbQueue.push({ clipId, path, probe });
  drainThumbQueue();
}

function drainThumbQueue(): void {
  while (activeThumbs < MAX_CONCURRENT_THUMBS && thumbQueue.length > 0) {
    const next = thumbQueue.shift();
    if (!next) return;
    activeThumbs += 1;
    void runThumbnail(next).finally(() => {
      activeThumbs -= 1;
      drainThumbQueue();
    });
  }
}

async function runThumbnail({ clipId, path, probe }: { clipId: string; path: string; probe: ClipProbe }): Promise<void> {
  const output = join(getPaths().cache, "thumbs", `${clipId}.jpg`);
  try {
    await engineSupervisor.ensureStarted();
    const time = Math.min(probe.durationSec / 2, 2);
    await engineSupervisor.call("media:thumbnail", { input: path, output, timeSec: time }, 60_000);
    notifyProgress(clipId, "thumbnail", 1, true, null);
    notifyChanged();
  } catch (error) {
    log.warn("thumbnail failed", { clipId, reason: String(error) });
  }
}

export async function importPaths(paths: string[]): Promise<{ results: ImportResult[]; mediaBase: string }> {
  await engineSupervisor.ensureStarted();
  const results: ImportResult[] = [];

  for (const path of paths) {
    try {
      const absolute = resolve(path);
      const stats = statSync(absolute);
      if (!stats.isFile()) throw new AppError("E_IO", "not a file");
      const fingerprint = fingerprintOf(absolute, stats.size, stats.mtimeMs);
      const existing = findExistingClip(absolute);
      if (existing && existing.probe) {
        results.push({ path, clipId: existing.id, error: null });
        ensureProxyReady(existing.id);
        ensureThumbnail(existing.id, absolute, existing.probe);
        notifyChanged();
        continue;
      }
      notifyProgress("", "probe", 0, false, null);
      const probe = (await engineSupervisor.call("media:probe", { path: absolute }, 900_000)) as ClipProbe;
      const clip = upsertClip({
        path: absolute,
        name: basename(absolute),
        size: stats.size,
        mtime: stats.mtimeMs,
        fingerprint,
        probe,
        existingId: existing?.id,
      });
      results.push({ path, clipId: clip.id, error: null });
      notifyProgress(clip.id, "probe", 1, true, null);
      notifyChanged();
      ensureThumbnail(clip.id, absolute, probe);
      ensureProxy(clip.id, absolute, probe);
    } catch (error) {
      results.push({ path, clipId: null, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { results, mediaBase: getMediaBase() };
}

export async function removeClip(id: string): Promise<void> {
  const row = listClipRows().find((clip) => clip.id === id);
  if (!row) return;
  deleteClip(id);
  proxyJobs.delete(id);
  proxyQueue.splice(0, proxyQueue.length, ...proxyQueue.filter((entry) => entry.clipId !== id));
  thumbQueue.splice(0, thumbQueue.length, ...thumbQueue.filter((entry) => entry.clipId !== id));
  const target = proxyFileFor(id);
  await rm(target, { force: true }).catch(() => undefined);
  await rm(`${target}.part.mp4`, { force: true }).catch(() => undefined);
  await rm(join(getPaths().cache, "thumbs", `${id}.jpg`), { force: true }).catch(() => undefined);
  await rm(join(getPaths().cache, "masks", id), { recursive: true, force: true }).catch(() => undefined);
  await rm(join(getPaths().cache, "alpha", id), { recursive: true, force: true }).catch(() => undefined);
  notifyChanged();
}

export function ensureProxyReady(id: string): void {
  const row = listClipRows().find((clip) => clip.id === id);
  if (!row?.probe) return;
  if (hasUsableProxy(id)) {
    if (row.proxyState !== "ready" || row.proxyPath !== proxyFileFor(id)) {
      patchClip(id, { proxyState: "ready", proxyPath: proxyFileFor(id), proxyError: null });
      notifyChanged();
    }
    return;
  }
  if (proxyJobs.has(id)) return;
  patchClip(id, { proxyState: "queued", proxyError: null });
  notifyChanged();
  void ensureProxy(id, row.path, row.probe);
}

export async function retryProxy(id: string): Promise<void> {
  ensureProxyReady(id);
}
