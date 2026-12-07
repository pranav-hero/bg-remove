import { z } from "zod";
import { backgroundSchema } from "./background";
import { refineSettingsSchema } from "./refine-params";

export const windowBoundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().min(400),
  height: z.number().min(300),
  maximized: z.boolean().default(false),
});

export const settingsSchema = z.object({
  version: z.number().int().default(1),
  resourceMode: z.enum(["eco", "balanced", "max"]).default("balanced"),
  autoEcoOnBattery: z.boolean().default(true),
  cacheDir: z.string().nullable().default(null),
  cacheLimitGB: z.number().min(1).max(500).default(40),
  outputDir: z.string().nullable().default(null),
  qualityDefaults: z
    .object({
      tier: z.enum(["fast", "balanced", "best"]).default("balanced"),
      edgeFeatherPx: z.number().min(0).max(40).default(1),
      edgeShrinkPx: z.number().min(-40).max(40).default(0),
      decontaminate: z.boolean().default(true),
      stabilize: z.boolean().default(true),
    })
    .default({ tier: "balanced", edgeFeatherPx: 1, edgeShrinkPx: 0, decontaminate: true, stabilize: true }),
  refineByClip: z
    .record(z.string(), z.object({ refine: refineSettingsSchema, background: backgroundSchema }))
    .default({}),
  exportOptions: z
    .object({
      format: z
        .enum(["prores4444", "prores4444xq", "png16", "tiff16", "exr16", "matte-seq", "matte-mov", "prores422hq", "h264", "h265"])
        .default("prores4444"),
      scope: z.enum(["combined", "per-object"]).default("combined"),
      bitDepth: z.enum(["auto", "8", "16"]).default("auto"),
      includeAudio: z.boolean().default(true),
      template: z.string().default("{clip}_{object}_{format}_{date}"),
    })
    .default({ format: "prores4444", scope: "combined", bitDepth: "auto", includeAudio: true, template: "{clip}_{object}_{format}_{date}" }),
  windowState: windowBoundsSchema.nullable().default(null),
  engineIdleUnloadMin: z.number().min(0).max(120).default(5),
  lastClipId: z.string().nullable().default(null),
});

export type Settings = z.infer<typeof settingsSchema>;
export type WindowBounds = z.infer<typeof windowBoundsSchema>;
export type SettingsPatch = Partial<Omit<Settings, "version">>;
