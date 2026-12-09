import { app } from "electron";
import { join } from "node:path";
import type { EngineInitConfig } from "../../../shared/engine-protocol";
import { InferenceManager } from "../infer/manager";
import type { ResourceMode } from "../infer/types";
import { MaskCacheStore } from "../masks/store";
import { MaskDecoderService } from "./decoder";
import { EmbeddingService } from "./embeddings";

let sharedManager: InferenceManager | null = null;
let sharedEmbeddings: EmbeddingService | null = null;
let sharedDecoder: MaskDecoderService | null = null;
let sharedMaskStore: MaskCacheStore | null = null;
let decoderWarmed = false;

export function modelsRoot(init: EngineInitConfig | null): string {
  if (init?.paths.modelsDir) return init.paths.modelsDir;
  const isPackaged = typeof app !== "undefined" && app?.isPackaged;
  if (isPackaged) return join(process.resourcesPath, "models");
  return join(process.cwd(), "resources", "models");
}

export function getInferenceManager(): InferenceManager {
  if (!sharedManager) sharedManager = new InferenceManager();
  return sharedManager;
}

export function getEmbeddingService(init: EngineInitConfig | null): EmbeddingService {
  if (!sharedEmbeddings) {
    sharedEmbeddings = new EmbeddingService(getInferenceManager(), modelsRoot(init), init?.resourceMode ?? "balanced");
  }
  return sharedEmbeddings;
}

export function getDecoderService(init: EngineInitConfig | null): MaskDecoderService {
  if (!sharedDecoder) {
    sharedDecoder = new MaskDecoderService(getInferenceManager(), getEmbeddingService(init), modelsRoot(init), init?.resourceMode ?? "balanced");
  }
  return sharedDecoder;
}

export function getMaskStore(init: EngineInitConfig | null): MaskCacheStore {
  if (!sharedMaskStore) {
    const dir = init ? join(init.paths.cache, "masks") : join(process.cwd(), ".cache-masks");
    sharedMaskStore = new MaskCacheStore(dir, 128);
  }
  return sharedMaskStore;
}

export function applyResourceMode(mode: ResourceMode): void {
  sharedEmbeddings?.setResourceMode(mode);
  sharedDecoder = null;
  decoderWarmed = false;
}

export function releaseClipEmbeddings(clipId: string): void {
  sharedEmbeddings?.releaseClip(clipId);
}

export function warmDecoderOnce(
  init: EngineInitConfig | null,
  runWarm: (decoder: MaskDecoderService) => Promise<unknown>,
): void {
  if (decoderWarmed) return;
  decoderWarmed = true;
  setImmediate(() => {
    void runWarm(getDecoderService(init)).catch(() => {
      decoderWarmed = false;
    });
  });
}
