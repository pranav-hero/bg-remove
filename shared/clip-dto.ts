import { z } from "zod";
import type { ClipProbe, ClipStatus, ProxyState } from "./clip";

export const clipSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  size: z.number(),
  mtime: z.number(),
  probe: z.custom<ClipProbe>().nullable(),
  proxyState: z.string(),
  proxyUrl: z.string().nullable(),
  thumbnailUrl: z.string().nullable(),
  status: z.string(),
  missing: z.boolean(),
  error: z.string().nullable(),
  created: z.string(),
});

export interface ClipSummary {
  id: string;
  name: string;
  path: string;
  size: number;
  mtime: number;
  probe: ClipProbe | null;
  proxyState: ProxyState;
  proxyUrl: string | null;
  thumbnailUrl: string | null;
  status: ClipStatus;
  missing: boolean;
  error: string | null;
  created: string;
}

export interface ImportResult {
  path: string;
  clipId: string | null;
  error: string | null;
}

export const importResultSchema = z.object({
  path: z.string(),
  clipId: z.string().nullable(),
  error: z.string().nullable(),
});

export const clipListSchema = z.object({
  clips: z.array(clipSummarySchema),
  mediaBase: z.string(),
});

export const promptInputSchema = z.object({
  objectId: z.string(),
  frame: z.number().int().min(0),
  kind: z.enum(["point", "box", "brush", "mask"]),
  payload: z.record(z.string(), z.unknown()),
  label: z.number().int().min(0).max(1),
});

export interface ClipProgressEvent {
  clipId: string;
  stage: "probe" | "thumbnail" | "proxy";
  percent: number;
  done: boolean;
  error: string | null;
}
