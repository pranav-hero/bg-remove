import type { z } from "zod";
import { z as zod } from "zod";
import { settingsSchema } from "./settings";

export const appInfoSchema = zod.object({
  name: zod.string(),
  version: zod.string(),
  electron: zod.string(),
  chrome: zod.string(),
  node: zod.string(),
  platform: zod.enum(["darwin", "win32", "linux"]),
  arch: zod.string(),
  isPackaged: zod.boolean(),
});

export type AppInfo = z.infer<typeof appInfoSchema>;

export const pingInputSchema = zod.object({ sentAt: zod.number() });
export const pingOutputSchema = zod.object({ echoed: zod.number(), now: zod.number() });

export type PingInput = z.infer<typeof pingInputSchema>;
export type PingOutput = z.infer<typeof pingOutputSchema>;

export const emptyInputSchema = zod.object({});

export interface ChannelContract<In extends z.ZodType = z.ZodType, Out extends z.ZodType = z.ZodType> {
  input: In;
  output: Out;
}

export const settingsPatchSchema = settingsSchema.omit({ version: true }).partial();

export const engineStatusSchema = zod.object({
  status: zod.enum(["stopped", "starting", "running", "failed"]),
});

export const engineBenchSchema = zod.object({
  iterations: zod.number().int().min(1).max(500).default(50),
  bytes: zod.number().int().min(1024).max(32 * 1024 * 1024).default(4 * 1024 * 1024),
});

export const engineBenchResultSchema = zod.object({
  roundTripMs: zod.object({ p50: zod.number(), p95: zod.number(), max: zod.number() }),
  throughputMBps: zod.number(),
  bytes: zod.number(),
});

export type EngineBenchResult = z.infer<typeof engineBenchResultSchema>;

const clipImportInputSchema = zod.object({ paths: zod.array(zod.string()).min(1) });

const clipImportOutputSchema = zod.object({
  results: zod.array(zod.object({ path: zod.string(), clipId: zod.string().nullable(), error: zod.string().nullable() })),
  mediaBase: zod.string(),
});

export const contracts = {
  "app:info": { input: emptyInputSchema, output: appInfoSchema },
  "app:ping": { input: pingInputSchema, output: pingOutputSchema },
  "settings:get": { input: emptyInputSchema, output: settingsSchema },
  "settings:update": { input: settingsPatchSchema, output: settingsSchema },
  "engine:start": { input: emptyInputSchema, output: engineStatusSchema },
  "engine:status": { input: emptyInputSchema, output: engineStatusSchema },
  "engine:bench": { input: engineBenchSchema, output: engineBenchResultSchema },
  "engine:port": { input: emptyInputSchema, output: zod.object({ attached: zod.boolean() }) },
  "clips:list": {
    input: emptyInputSchema,
    output: zod.object({
      clips: zod.array(
        zod.object({
          id: zod.string(),
          name: zod.string(),
          path: zod.string(),
          size: zod.number(),
          mtime: zod.number(),
          probe: zod.unknown().nullable(),
          proxyState: zod.string(),
          proxyUrl: zod.string().nullable(),
          thumbnailUrl: zod.string().nullable(),
          status: zod.string(),
          missing: zod.boolean(),
          error: zod.string().nullable(),
          created: zod.string(),
        }),
      ),
      mediaBase: zod.string(),
    }),
  },
  "clips:import": { input: clipImportInputSchema, output: clipImportOutputSchema },
  "clips:remove": { input: zod.object({ id: zod.string() }), output: zod.object({ removed: zod.boolean() }) },
  "clips:reveal": { input: zod.object({ id: zod.string() }), output: zod.object({ revealed: zod.boolean() }) },
  "clips:choose": { input: emptyInputSchema, output: zod.object({ paths: zod.array(zod.string()) }) },
  "clips:prepare": { input: zod.object({ id: zod.string() }), output: zod.object({ started: zod.boolean() }) },
  "objects:list": {
    input: zod.object({ clipId: zod.string() }),
    output: zod.object({
      objects: zod.array(zod.unknown()),
    }),
  },
  "objects:save": {
    input: zod.object({ clipId: zod.string(), objects: zod.array(zod.unknown()) }),
    output: zod.object({ saved: zod.boolean() }),
  },
  "seg:prepare": {
    input: zod.object({ clipId: zod.string(), frame: zod.number().int().min(0) }),
    output: zod.object({ ready: zod.boolean(), encodeMs: zod.number(), cached: zod.boolean() }),
  },
  "track:run": {
    input: zod.object({
      clipId: zod.string(),
      objectId: zod.string(),
      direction: zod.enum(["forward", "backward", "both"]),
      anchorFrame: zod.number().int().min(0),
      minFrame: zod.number().int().min(0),
      maxFrame: zod.number().int().min(0),
    }),
    output: zod.object({ frames: zod.number() }),
  },
  "track:cancel": {
    input: zod.object({ clipId: zod.string(), objectId: zod.string() }),
    output: zod.object({ canceled: zod.boolean() }),
  },
  "masks:coverage": {
    input: zod.object({ clipId: zod.string(), objectId: zod.string() }),
    output: zod.object({ coverage: zod.array(zod.object({ frame: zod.number(), state: zod.string() })) }),
  },
  "jobs:list": {
    input: emptyInputSchema,
    output: zod.object({ jobs: zod.array(zod.unknown()) }),
  },
  "jobs:enqueue": {
    input: zod.object({
      type: zod.enum(["render", "process"]),
      clipId: zod.string().nullable(),
      params: zod.record(zod.string(), zod.unknown()),
      priority: zod.number().int().default(0),
    }),
    output: zod.object({ job: zod.unknown() }),
  },
  "jobs:control": {
    input: zod.object({
      id: zod.string(),
      action: zod.enum(["pause", "resume", "cancel", "retry"]),
    }),
    output: zod.object({ ok: zod.boolean() }),
  },
  "outputs:list": {
    input: zod.object({ jobId: zod.string().nullable().optional() }),
    output: zod.object({ outputs: zod.array(zod.unknown()) }),
  },
  "outputs:reveal": {
    input: zod.object({ path: zod.string() }),
    output: zod.object({ revealed: zod.boolean() }),
  },
  "outputs:open": {
    input: zod.object({ path: zod.string() }),
    output: zod.object({ opened: zod.boolean() }),
  },
  "files:chooseDir": {
    input: zod.object({ kind: zod.enum(["output", "cache"]) }),
    output: zod.object({ path: zod.string().nullable() }),
  },
  "files:chooseSavePath": {
    input: zod.object({ defaultName: zod.string(), format: zod.string() }),
    output: zod.object({ path: zod.string().nullable() }),
  },
  "cache:stats": {
    input: emptyInputSchema,
    output: zod.object({
      totalBytes: zod.number(),
      proxiesBytes: zod.number(),
      thumbsBytes: zod.number(),
      masksBytes: zod.number(),
      alphaBytes: zod.number(),
    }),
  },
  "cache:clear": {
    input: zod.object({ scope: zod.enum(["all", "proxies", "thumbs", "masks", "alpha"]) }),
    output: zod.object({ cleared: zod.boolean() }),
  },
  "app:openLogs": {
    input: emptyInputSchema,
    output: zod.object({ opened: zod.boolean() }),
  },
  "app:diagnostics": {
    input: emptyInputSchema,
    output: zod.object({ report: zod.string() }),
  },
} as const;

export type RequestContracts = typeof contracts;
export type RequestName = keyof RequestContracts;
export type InputOf<C extends RequestName> = z.infer<RequestContracts[C]["input"]>;
export type OutputOf<C extends RequestName> = z.infer<RequestContracts[C]["output"]>;

export interface SettingsChangedPayload {
  revision: number;
}

export interface EngineStatusPayload {
  status: "stopped" | "starting" | "running" | "failed";
}

export interface EngineProgressPayload {
  method: string;
  params: unknown;
}

export interface ClipProgressPayload {
  clipId: string;
  stage: "probe" | "thumbnail" | "proxy";
  percent: number;
  done: boolean;
  error: string | null;
}

export interface EventPayloads {
  "app:settings-changed": SettingsChangedPayload;
  "engine:status": EngineStatusPayload;
  "engine:event": EngineProgressPayload;
  "clips:changed": Record<string, never>;
  "clips:progress": ClipProgressPayload;
  "jobs:changed": Record<string, never>;
  "jobs:progress": { jobId: string; stage: string; frame: number; total: number; fps: number; etaSec: number; percent: number };
  "outputs:changed": Record<string, never>;
}

export type IpcSuccess<T> = { ok: true; data: T };
export type IpcFailure = { ok: false; error: { code: string; message: string; retryable: boolean } };
export type IpcResult<T> = IpcSuccess<T> | IpcFailure;
