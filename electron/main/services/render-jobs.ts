import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BackgroundSource } from "../../../shared/background";
import type { ClipRecord } from "../../../shared/clip";
import { formatOutputName, resolveScopedObjectLabel, resolveUniquePath } from "../../../shared/output-naming";
import type { ExportScope, OutputFormat } from "../../../shared/output-naming";
import { DEFAULT_EDGE_PARAMS, DEFAULT_REFINE_SETTINGS } from "../../../shared/refine-params";
import type { RefineSettings } from "../../../shared/refine-params";
import type { OutputKind } from "../../../shared/job";
import { AppError } from "../../../shared/app-error";
import { engineSupervisor } from "./engine-supervisor";
import { getClip } from "./clip-repository";
import { addOutput, verifyOutput } from "./job-repository";
import { listClipObjects } from "./object-repository";
import type { StoredObject } from "./object-repository";
import { maskSignature, promptsByFrame } from "./object-prompts";
import { getPaths } from "./paths";
import { getSettings } from "./settings";
import { broadcastEvent } from "./events";

export interface RenderJobParams {
  clipId: string;
  objectIds: string[];
  format: OutputFormat;
  scope: ExportScope;
  bitDepth: "auto" | "8" | "16";
  includeAudio: boolean;
  outputName: string;
  outputPath?: string;
  template?: string;
  startFrame: number;
  endFrame: number;
  refine: RefineSettings;
  background: BackgroundSource;
}

export interface RenderOutcome {
  path: string;
  bytes: number;
}

const extensions: Record<OutputFormat, string> = {
  prores4444: ".mov",
  prores4444xq: ".mov",
  png16: "",
  tiff16: "",
  exr16: "",
  "matte-seq": "",
  "matte-mov": ".mov",
  prores422hq: ".mov",
  h264: ".mp4",
  h265: ".mp4",
  webm: ".webm",
};

const outputKinds: Record<OutputFormat, OutputKind> = {
  prores4444: "prores4444",
  prores4444xq: "prores4444",
  png16: "png",
  tiff16: "tiff",
  exr16: "exr",
  "matte-seq": "matte",
  "matte-mov": "matte",
  prores422hq: "composite",
  h264: "composite",
  h265: "composite",
  webm: "webm",
};

export function isSequenceFormat(format: OutputFormat): boolean {
  return format === "png16" || format === "tiff16" || format === "exr16" || format === "matte-seq";
}

export function exportDirectory(): string {
  const settings = getSettings();
  const dir = settings.outputDir ?? join(getPaths().root, "exports");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function outputPathFor(params: RenderJobParams, clip: ClipRecord, objectName: string): string {
  if (params.outputPath) {
    mkdirSync(dirname(params.outputPath), { recursive: true });
    return params.outputPath;
  }
  const dir = exportDirectory();
  const template = params.template ?? "{clip}_{object}_{format}_{date}";
  const base = formatOutputName(template, {
    clip: clip.name.replace(/\.[^.]+$/, ""),
    object: resolveScopedObjectLabel(params.scope, objectName),
    format: params.format,
  });
  const ready = (candidate: string) => existsSync(candidate);
  if (isSequenceFormat(params.format)) {
    return resolveUniquePath(join(dir, base), ready);
  }
  return resolveUniquePath(join(dir, `${base}${extensions[params.format]}`), ready);
}

function resolveBitDepth(requested: "auto" | "8" | "16", sourceBitDepth: number): number {
  if (requested === "8") return 8;
  if (requested === "16") return 16;
  return sourceBitDepth > 8 ? 16 : 8;
}

function resolveRefine(raw: unknown): RefineSettings {
  const input = (raw ?? {}) as Partial<RefineSettings> & { edge?: Partial<RefineSettings["edge"]> };
  return {
    ...DEFAULT_REFINE_SETTINGS,
    ...input,
    tier: input.tier === "fast" || input.tier === "best" ? input.tier : "balanced",
    edge: { ...DEFAULT_EDGE_PARAMS, ...(input.edge ?? {}) },
  };
}

export function readRenderParams(raw: Record<string, unknown>): RenderJobParams {
  const format = raw.format as OutputFormat;
  if (!(format in extensions)) throw new AppError("E_VALIDATION", "choose a valid output format", false);
  const clipId = String(raw.clipId ?? "");
  if (!clipId) throw new AppError("E_VALIDATION", "missing clip", false);
  const startFrame = Math.max(0, Number(raw.startFrame ?? 0));
  const endFrame = Math.max(startFrame, Number(raw.endFrame ?? startFrame));
  const scope = raw.scope === "per-object" ? "per-object" : "combined";
  return {
    clipId,
    objectIds: Array.isArray(raw.objectIds) ? raw.objectIds.map(String) : [],
    format,
    scope,
    bitDepth: raw.bitDepth === "8" || raw.bitDepth === "16" ? raw.bitDepth : "auto",
    includeAudio: raw.includeAudio !== false,
    outputName: String(raw.outputName ?? "export"),
    outputPath: typeof raw.outputPath === "string" && raw.outputPath.trim() ? raw.outputPath.trim() : undefined,
    template: typeof raw.template === "string" ? raw.template : undefined,
    startFrame,
    endFrame,
    refine: resolveRefine(raw.refine),
    background: (raw.background as BackgroundSource) ?? { kind: "transparent" },
  };
}

export function clipForJob(params: RenderJobParams): { clip: ClipRecord; probe: NonNullable<ClipRecord["probe"]>; objects: StoredObject[] } {
  const clip = getClip(params.clipId);
  if (!clip) throw new AppError("E_NOT_FOUND", "clip not found", false);
  if (!clip.probe) throw new AppError("E_VALIDATION", "clip has no probe data", false);
  if (!existsSync(clip.path)) throw new AppError("E_IO", "source file is missing", false);
  const all = listClipObjects(params.clipId);
  const wanted = new Set(params.objectIds);
  const objects = all.filter((object) => wanted.has(object.id));
  if (objects.length === 0) throw new AppError("E_VALIDATION", "create and prompt an object first", false);
  if (!objects.some((object) => object.prompts.length > 0)) {
    throw new AppError("E_VALIDATION", "add a prompt to an object before exporting", false);
  }
  return { clip, probe: clip.probe, objects };
}

export async function needsTracking(params: RenderJobParams, objects: StoredObject[]): Promise<boolean> {
  const expected = params.endFrame - params.startFrame + 1;
  for (const object of objects) {
    if (object.prompts.length === 0) continue;
    const res = (await engineSupervisor.call("masks:coverage", { clipId: params.clipId, objectId: object.id }, 10_000)) as {
      coverage: Array<{ frame: number; state: string }>;
    };
    const valid = new Set<number>();
    for (const item of res.coverage) {
      if (item.frame >= params.startFrame && item.frame <= params.endFrame && item.state !== "stale") {
        valid.add(item.frame);
      }
    }
    if (valid.size < expected) return true;
  }
  return false;
}

export async function assertTrackedMasks(params: RenderJobParams, objects: StoredObject[]): Promise<void> {
  let covered = 0;
  for (const object of objects) {
    if (object.prompts.length === 0) continue;
    const res = (await engineSupervisor.call("masks:coverage", { clipId: params.clipId, objectId: object.id }, 10_000)) as {
      coverage: Array<{ frame: number; state: string }>;
    };
    covered += res.coverage.filter((item) => item.state !== "stale" && item.frame >= params.startFrame && item.frame <= params.endFrame).length;
  }
  if (covered === 0) {
    throw new AppError("E_VALIDATION", "no tracked masks in the export range, run Process (Track + Render) first", false);
  }
}

export async function trackForRender(
  params: RenderJobParams,
  probe: NonNullable<ClipRecord["probe"]>,
  objects: StoredObject[],
  report: (values: { stage: string; frame: number; total: number; fps: number; etaSec: number; percent: number }) => void,
  signal: AbortSignal,
): Promise<void> {
  const clip = getClip(params.clipId);
  if (!clip?.proxyPath) throw new AppError("E_NOT_FOUND", "proxy is not ready", true);
  const promptable = objects.filter((object) => object.prompts.length > 0);
  let completed = 0;
  const framesPerObject = Math.max(1, params.endFrame - params.startFrame + 1);
  const total = framesPerObject * promptable.length;
  for (const object of promptable) {
    if (signal.aborted) throw new AppError("E_CANCELED", "tracking canceled", false);
    const anchors = object.prompts.map((prompt) => prompt.frame).sort((a, b) => a - b);
    const anchor = anchors.find((frame) => frame >= params.startFrame && frame <= params.endFrame) ?? anchors[0]!;
    const before = completed;
    await engineSupervisor.call(
      "track:run",
      {
        clipId: params.clipId,
        objectId: object.id,
        proxyPath: clip.proxyPath,
        fpsNum: probe.fps.num,
        fpsDen: probe.fps.den,
        sourceWidth: probe.width,
        sourceHeight: probe.height,
        direction: "both",
        anchorFrame: anchor,
        minFrame: params.startFrame,
        maxFrame: params.endFrame,
        promptHash: maskSignature([object]),
        promptsByFrame: promptsByFrame(object),
      },
      3_600_000,
      (values) => {
        const frames = Number(values.completed ?? 0);
        const objectTotal = Math.max(1, Number(values.total ?? framesPerObject));
        const overall = Math.min(total, before + frames);
        completed = Math.max(completed, overall);
        report({
          stage: "track",
          frame: overall,
          total,
          fps: Number(values.fps ?? 0),
          etaSec: Number(values.etaSec ?? 0),
          percent: Math.min(1, overall / total),
        });
        return void objectTotal;
      },
      signal,
    );
    completed = before + framesPerObject;
    report({
      stage: "track",
      frame: completed,
      total,
      fps: 0,
      etaSec: 0,
      percent: Math.min(1, completed / total),
    });
  }
}

async function renderOne(
  params: RenderJobParams,
  clip: ClipRecord,
  probe: NonNullable<ClipRecord["probe"]>,
  objectIds: string[],
  objectName: string,
  signature: string,
  index: number,
  count: number,
  report: (values: { stage: string; frame: number; total: number; fps: number; etaSec: number; percent: number }) => void,
  signal: AbortSignal,
): Promise<RenderOutcome> {
  const outputPath = outputPathFor(params, clip, objectName);
  const bitDepth = resolveBitDepth(params.bitDepth, probe.bitDepth);
  const frames = params.endFrame - params.startFrame + 1;
  const hasAudio = params.includeAudio && probe.audio.length > 0;
  const result = (await engineSupervisor.call(
    "render:run",
    {
      clipId: params.clipId,
      sourcePath: clip.path,
      outputPath,
      outputFormat: params.format,
      objectIds,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      startFrame: params.startFrame,
      endFrame: params.endFrame,
      bitDepth,
      startTimeSec: probe.startTimeSec,
      timecode: probe.timecode,
      colorPrimaries: probe.colorPrimaries,
      colorTransfer: probe.colorTransfer,
      colorMatrix: probe.colorMatrix,
      refine: params.refine,
      background: params.background,
      maskSignature: signature,
      includeAudio: hasAudio,
      audioOffsetSec: 0,
    },
    3_600_000,
    (values) => {
      const completed = Number(values.completed ?? 0);
      const overall = index * frames + completed;
      report({
        stage: "render",
        frame: overall,
        total: frames * count,
        fps: Number(values.fps ?? 0),
        etaSec: Number(values.etaSec ?? 0),
        percent: Math.min(1, overall / Math.max(1, frames * count)),
      });
    },
    signal,
  )) as { outputPath: string; bytes: number };
  return { path: result.outputPath, bytes: result.bytes };
}

export async function renderForJob(
  params: RenderJobParams,
  report: (values: { stage: string; frame: number; total: number; fps: number; etaSec: number; percent: number }) => void,
  signal: AbortSignal,
): Promise<RenderOutcome[]> {
  const { clip, probe, objects } = clipForJob(params);
  const signature = maskSignature(objects);
  const targets =
    params.scope === "per-object"
      ? objects.map((object) => ({ objectIds: [object.id], name: object.name }))
      : [{ objectIds: objects.map((object) => object.id), name: "combined" }];
  const outcomes: RenderOutcome[] = [];
  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index]!;
    const outcome = await renderOne(params, clip, probe, target.objectIds, target.name, signature, index, targets.length, report, signal);
    outcomes.push(outcome);
  }
  return outcomes;
}

export function recordOutputs(jobId: string, params: RenderJobParams, outcomes: RenderOutcome[]): void {
  for (const outcome of outcomes) {
    const record = addOutput(jobId, outcome.path, outputKinds[params.format], outcome.bytes);
    verifyOutput(record.id);
  }
  broadcastEvent("outputs:changed", {});
}
