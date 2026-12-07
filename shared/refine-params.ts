import { z } from "zod";

export interface EdgeParams {
  shrinkGrowPx: number;
  featherPx: number;
  softness: number;
  clipBlack: number;
  clipWhite: number;
  smoothPx: number;
}

export const DEFAULT_EDGE_PARAMS: EdgeParams = {
  shrinkGrowPx: 0,
  featherPx: 0,
  softness: 0,
  clipBlack: 0,
  clipWhite: 1,
  smoothPx: 0,
};

export const EDGE_PARAM_RANGES = {
  shrinkGrowPx: { min: -20, max: 20, step: 0.5 },
  featherPx: { min: 0, max: 40, step: 0.5 },
  softness: { min: -1, max: 1, step: 0.05 },
  clipBlack: { min: 0, max: 0.9, step: 0.01 },
  clipWhite: { min: 0.1, max: 1, step: 0.01 },
  smoothPx: { min: 0, max: 20, step: 0.5 },
} as const;

export type QualityTier = "fast" | "balanced" | "best";

export interface RefineSettings {
  tier: QualityTier;
  hairDetail: number;
  edge: EdgeParams;
  decontaminate: boolean;
  decontaminateStrength: number;
  stabilize: boolean;
  stabilizeStrength: number;
}

export const DEFAULT_REFINE_SETTINGS: RefineSettings = {
  tier: "balanced",
  hairDetail: 0.5,
  edge: DEFAULT_EDGE_PARAMS,
  decontaminate: true,
  decontaminateStrength: 0.7,
  stabilize: true,
  stabilizeStrength: 0.6,
};

export const edgeParamsSchema = z.object({
  shrinkGrowPx: z.number().min(-20).max(20).default(0),
  featherPx: z.number().min(0).max(40).default(0),
  softness: z.number().min(-1).max(1).default(0),
  clipBlack: z.number().min(0).max(0.9).default(0),
  clipWhite: z.number().min(0.1).max(1).default(1),
  smoothPx: z.number().min(0).max(20).default(0),
});

export const refineSettingsSchema = z.object({
  tier: z.enum(["fast", "balanced", "best"]).default("balanced"),
  hairDetail: z.number().min(0).max(1).default(0.5),
  edge: edgeParamsSchema.default(DEFAULT_EDGE_PARAMS),
  decontaminate: z.boolean().default(true),
  decontaminateStrength: z.number().min(0).max(1).default(0.7),
  stabilize: z.boolean().default(true),
  stabilizeStrength: z.number().min(0).max(1).default(0.6),
});
