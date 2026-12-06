import type { Settings } from "./settings";

export type ResourceMode = Settings["resourceMode"];

export interface ModeProfile {
  priority: "low" | "below-normal" | "normal";
  dutyCyclePct: number;
  framesInFlight: number;
  postThreads: (cores: number) => number;
  engineRssMB: number;
  embeddingCacheMB: number;
}

export const RESOURCE_MODES: Record<ResourceMode, ModeProfile> = {
  eco: {
    priority: "low",
    dutyCyclePct: 50,
    framesInFlight: 1,
    postThreads: () => 2,
    engineRssMB: 2048,
    embeddingCacheMB: 128,
  },
  balanced: {
    priority: "below-normal",
    dutyCyclePct: 80,
    framesInFlight: 2,
    postThreads: (cores) => Math.max(2, Math.floor(cores / 2)),
    engineRssMB: 3072,
    embeddingCacheMB: 256,
  },
  max: {
    priority: "normal",
    dutyCyclePct: 100,
    framesInFlight: 3,
    postThreads: (cores) => Math.max(1, cores - 1),
    engineRssMB: 4096,
    embeddingCacheMB: 512,
  },
};
