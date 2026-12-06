import { z } from "zod";

export const ENGINE_PROTOCOL_VERSION = 1;

export const engineRequestSchema = z.object({
  v: z.literal(ENGINE_PROTOCOL_VERSION),
  kind: z.literal("request"),
  id: z.string(),
  method: z.string(),
  params: z.unknown().optional(),
});

export const engineResponseSchema = z.object({
  v: z.literal(ENGINE_PROTOCOL_VERSION),
  kind: z.literal("response"),
  id: z.string(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }).optional(),
});

export const engineEventSchema = z.object({
  v: z.literal(ENGINE_PROTOCOL_VERSION),
  kind: z.literal("event"),
  method: z.string(),
  params: z.unknown().optional(),
});

export const engineCancelSchema = z.object({
  v: z.literal(ENGINE_PROTOCOL_VERSION),
  kind: z.literal("cancel"),
  id: z.string(),
});

export const engineMessageSchema = z.discriminatedUnion("kind", [
  engineRequestSchema,
  engineResponseSchema,
  engineEventSchema,
  engineCancelSchema,
]);

export type EngineRequest = z.infer<typeof engineRequestSchema>;
export type EngineResponse = z.infer<typeof engineResponseSchema>;
export type EngineEvent = z.infer<typeof engineEventSchema>;
export type EngineCancel = z.infer<typeof engineCancelSchema>;
export type EngineMessage = z.infer<typeof engineMessageSchema>;

export interface EngineInitConfig {
  paths: { cache: string; temp: string; logs: string; binDir: string; modelsDir: string };
  logLevel: "debug" | "info" | "warn" | "error";
  resourceMode: "eco" | "balanced" | "max";
  priority: "low" | "below-normal" | "normal";
}
