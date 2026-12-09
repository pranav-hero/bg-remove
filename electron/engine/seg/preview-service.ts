import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EngineInitConfig } from "../../../shared/engine-protocol";
import type { RefineSettings } from "../../../shared/refine-params";
import type { InferenceManager } from "../infer/manager";
import type { MaskCacheStore } from "../masks/store";
import type { MethodMap } from "../media";
import { MattingService } from "../refine/matting";
import { renderSingleFrame } from "../render/pipeline";

const rgbCache = new Map<string, Uint8Array>();

function putRgbCache(key: string, value: Uint8Array): void {
  if (rgbCache.has(key)) rgbCache.delete(key);
  rgbCache.set(key, value);
  while (rgbCache.size > 4) {
    const first = rgbCache.keys().next().value;
    if (!first) break;
    rgbCache.delete(first);
  }
}

export async function computeRefinePreview(options: {
  init: EngineInitConfig;
  manager: InferenceManager;
  modelsRoot: string;
  maskStore: MaskCacheStore;
  methods: MethodMap;
  signal: AbortSignal;
  clipId: string;
  objectIds: string[];
  frame: number;
  proxyPath?: string;
  fpsNum?: number;
  fpsDen?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  refine: RefineSettings;
}) {
  const records = options.objectIds
    .map((id) => options.maskStore.read(options.clipId, id, options.frame))
    .filter((rec): rec is NonNullable<typeof rec> => Boolean(rec) && rec!.state !== "stale");
  if (records.length === 0) return { skipped: true };

  const srcW = options.sourceWidth ?? records[0]!.sourceWidth ?? 1920;
  const srcH = options.sourceHeight ?? records[0]!.sourceHeight ?? 1080;
  const previewSize = Math.min(960, Math.max(srcW, srcH));
  const scale = Math.min(1, previewSize / Math.max(srcW, srcH));
  const pW = Math.max(1, Math.round(srcW * scale));
  const pH = Math.max(1, Math.round(srcH * scale));
  const cacheKey = `${options.clipId}:${options.frame}:${pW}x${pH}`;
  let rgb = rgbCache.get(cacheKey);
  if (!rgb) {
    rgb = new Uint8Array(pW * pH * 3);
    const resolvedProxy =
      options.proxyPath && existsSync(options.proxyPath)
        ? options.proxyPath
        : join(options.init.paths.cache, "proxies", `${options.clipId}.mp4`);
    const readFrame = options.methods.get("media:frame");
    if (existsSync(resolvedProxy) && options.fpsNum && options.fpsDen && readFrame) {
      try {
        const frameData = (await readFrame(
          {
            input: resolvedProxy,
            frame: options.frame,
            fpsNum: options.fpsNum,
            fpsDen: options.fpsDen,
            modelSize: Math.max(pW, pH),
            sourceWidth: srcW,
            sourceHeight: srcH,
          },
          options.signal,
        )) as { data: Buffer };
        const side = Math.max(pW, pH);
        const offX = Math.floor((side - pW) / 2);
        const offY = Math.floor((side - pH) / 2);
        for (let y = 0; y < pH; y += 1) {
          const srcOff = ((offY + y) * side + offX) * 3;
          rgb.set(frameData.data.subarray(srcOff, srcOff + pW * 3), y * pW * 3);
        }
        putRgbCache(cacheKey, rgb);
      } catch {
        rgb.fill(0);
      }
    }
  }

  const matting = new MattingService(options.manager, options.modelsRoot, options.init.resourceMode);
  const single = await renderSingleFrame({
    ffmpeg: "",
    clipId: options.clipId,
    objectIds: options.objectIds,
    frame: options.frame,
    width: pW,
    height: pH,
    fps: { num: options.fpsNum ?? 30, den: options.fpsDen ?? 1 },
    bitDepth: 8,
    refine: { ...options.refine, tier: options.refine.tier === "best" ? "balanced" : options.refine.tier },
    background: { kind: "transparent" },
    maskStore: options.maskStore,
    matting,
    sourceRgb: rgb,
    skipColor: !options.refine.decontaminate,
  });

  const fullAlpha = single.fullAlpha;
  let minX = pW;
  let minY = pH;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < pH; y += 1) {
    const rowOff = y * pW;
    for (let x = 0; x < pW; x += 1) {
      if (fullAlpha[rowOff + x]! > 0.004) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { skipped: false, roi: { x: 0, y: 0, width: pW, height: pH }, alpha: fullAlpha, spaceWidth: pW, spaceHeight: pH };
  }

  const rW = maxX - minX + 1;
  const rH = maxY - minY + 1;
  const croppedAlpha = new Float32Array(rW * rH);
  const croppedRgb = options.refine.decontaminate ? new Uint8Array(rW * rH * 3) : undefined;
  const cleanRgb = single.rgbaOrRgb as Uint8Array;
  for (let y = 0; y < rH; y += 1) {
    const srcOff = (minY + y) * pW + minX;
    croppedAlpha.set(fullAlpha.subarray(srcOff, srcOff + rW), y * rW);
    if (croppedRgb) {
      croppedRgb.set(cleanRgb.subarray(srcOff * 3, (srcOff + rW) * 3), y * rW * 3);
    }
  }

  return {
    skipped: false,
    roi: { x: minX, y: minY, width: rW, height: rH },
    alpha: croppedAlpha,
    rgb: croppedRgb,
    spaceWidth: pW,
    spaceHeight: pH,
  };
}
