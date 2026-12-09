import type { BackgroundSource } from "@shared/background";
import { letterboxRect } from "@shared/geometry";
import type { MaskCandidate } from "@shared/selection";
import type { DisplayMode } from "@/lib/store";

export interface PreviewMask {
  candidate: MaskCandidate;
  color: string;
}

export interface RefinedPreview {
  roi: { x: number; y: number; width: number; height: number };
  alpha: Float32Array;
  rgb?: Uint8Array;
  spaceWidth?: number;
  spaceHeight?: number;
}

export interface PreviewInput {
  mode: DisplayMode;
  canvas: HTMLCanvasElement;
  video: HTMLVideoElement;
  container: HTMLDivElement;
  zoom: number;
  panX: number;
  panY: number;
  sourceWidth: number;
  sourceHeight: number;
  masks: PreviewMask[];
  background: BackgroundSource;
  refined: RefinedPreview | null;
}

interface CanvasSurface {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
}

let alphaSurface: CanvasSurface | null = null;
let maskSurface: (CanvasSurface & { image: ImageData }) | null = null;
let refinedSurface: (CanvasSurface & { image: ImageData }) | null = null;
let refinedRgbSurface: (CanvasSurface & { image: ImageData }) | null = null;
let frameSurface: CanvasSurface | null = null;

function ensureSurface(current: CanvasSurface | null, width: number, height: number): CanvasSurface | null {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  if (current && current.canvas.width === w && current.canvas.height === h) {
    return current;
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  if (!context) return null;
  return { canvas, context };
}

function ensureImageSurface(
  current: (CanvasSurface & { image: ImageData }) | null,
  width: number,
  height: number,
): (CanvasSurface & { image: ImageData }) | null {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  if (current && current.canvas.width === w && current.canvas.height === h) {
    current.image.data.fill(0);
    return current;
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(w, h);
  return { canvas, context, image };
}

function buildRefinedAlphaSurface(
  refined: RefinedPreview,
  sourceWidth: number,
  sourceHeight: number,
): HTMLCanvasElement | null {
  const { roi, alpha } = refined;
  if (roi.width <= 0 || roi.height <= 0 || alpha.length < roi.width * roi.height) return null;
  const sw = Math.max(1, refined.spaceWidth ?? sourceWidth);
  const sh = Math.max(1, refined.spaceHeight ?? sourceHeight);
  alphaSurface = ensureSurface(alphaSurface, sw, sh);
  if (!alphaSurface) return null;
  refinedSurface = ensureImageSurface(refinedSurface, roi.width, roi.height);
  if (!refinedSurface) return null;
  const data = refinedSurface.image.data;
  const count = roi.width * roi.height;
  for (let index = 0; index < count; index += 1) {
    const value = Math.max(0, Math.min(255, Math.round((alpha[index] ?? 0) * 255)));
    if (value === 0) continue;
    const pixel = index * 4;
    data[pixel] = 255;
    data[pixel + 1] = 255;
    data[pixel + 2] = 255;
    data[pixel + 3] = value;
  }
  refinedSurface.context.putImageData(refinedSurface.image, 0, 0);
  alphaSurface.context.clearRect(0, 0, sw, sh);
  alphaSurface.context.drawImage(refinedSurface.canvas, 0, 0, roi.width, roi.height, roi.x, roi.y, roi.width, roi.height);
  return alphaSurface.canvas;
}

function buildAlpha(
  sourceWidth: number,
  sourceHeight: number,
  masks: PreviewMask[],
  refined: RefinedPreview | null,
): { canvas: HTMLCanvasElement; isFullFrame: boolean } | null {
  if (refined && masks.length > 0) {
    const canvas = buildRefinedAlphaSurface(refined, sourceWidth, sourceHeight);
    if (canvas) return { canvas, isFullFrame: true };
  }
  const size = 512;
  alphaSurface = ensureSurface(alphaSurface, size, size);
  if (!alphaSurface) return null;
  const { canvas: alpha, context } = alphaSurface;
  context.clearRect(0, 0, size, size);
  for (const item of masks) {
    const mw = item.candidate.width;
    const mh = item.candidate.height;
    maskSurface = ensureImageSurface(maskSurface, mw, mh);
    if (!maskSurface) continue;
    const data = maskSurface.image.data;
    const mask = item.candidate.mask;
    for (let index = 0; index < mask.length; index += 1) {
      const value = mask[index] ?? 0;
      if (value === 0) continue;
      const pixel = index * 4;
      data[pixel] = 255;
      data[pixel + 1] = 255;
      data[pixel + 2] = 255;
      data[pixel + 3] = value;
    }
    maskSurface.context.putImageData(maskSurface.image, 0, 0);
    context.drawImage(maskSurface.canvas, 0, 0, mw, mh, 0, 0, size, size);
  }
  return { canvas: alpha, isFullFrame: false };
}

function paintChecker(context: CanvasRenderingContext2D, width: number, height: number): void {
  context.fillStyle = "#141416";
  context.fillRect(0, 0, width, height);
  const size = 10;
  context.fillStyle = "#1f1f23";
  for (let y = 0; y < height; y += size) {
    for (let x = 0; x < width; x += size) {
      if (((x / size) | 0) % 2 === ((y / size) | 0) % 2) context.fillRect(x, y, size, size);
    }
  }
}

function paintRefinedRgb(
  context: CanvasRenderingContext2D,
  refined: RefinedPreview,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
): void {
  const { roi, rgb } = refined;
  if (!rgb || roi.width <= 0 || roi.height <= 0 || rgb.length < roi.width * roi.height * 3) return;
  refinedRgbSurface = ensureImageSurface(refinedRgbSurface, roi.width, roi.height);
  if (!refinedRgbSurface) return;
  const data = refinedRgbSurface.image.data;
  const count = roi.width * roi.height;
  for (let i = 0; i < count; i += 1) {
    const src = i * 3;
    const dst = i * 4;
    data[dst] = rgb[src] ?? 0;
    data[dst + 1] = rgb[src + 1] ?? 0;
    data[dst + 2] = rgb[src + 2] ?? 0;
    data[dst + 3] = 255;
  }
  refinedRgbSurface.context.putImageData(refinedRgbSurface.image, 0, 0);
  const sw = refined.spaceWidth ?? sourceWidth;
  const sh = refined.spaceHeight ?? sourceHeight;
  const dx = (roi.x / Math.max(1, sw)) * targetWidth;
  const dy = (roi.y / Math.max(1, sh)) * targetHeight;
  const dw = (roi.width / Math.max(1, sw)) * targetWidth;
  const dh = (roi.height / Math.max(1, sh)) * targetHeight;
  context.save();
  context.imageSmoothingEnabled = true;
  context.drawImage(refinedRgbSurface.canvas, 0, 0, roi.width, roi.height, dx, dy, dw, dh);
  context.restore();
}

export function paintPreview(input: PreviewInput): void {
  const { canvas, video, container, mode, sourceWidth, sourceHeight } = input;
  const rect = container.getBoundingClientRect();
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (width <= 0 || height <= 0 || rect.width <= 0 || rect.height <= 0) return;
  const base = Math.min(rect.width / width, rect.height / height);
  const scale = base * input.zoom;
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.round(drawWidth * dpr);
  const targetH = Math.round(drawHeight * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  canvas.style.left = video.style.left;
  canvas.style.top = video.style.top;
  canvas.style.width = video.style.width;
  canvas.style.height = video.style.height;
  const context = canvas.getContext("2d");
  if (!context) return;

  if (mode === "source" || video.readyState < 2) return;

  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, drawWidth, drawHeight);

  const built = buildAlpha(sourceWidth, sourceHeight, input.masks, input.refined);
  frameSurface = ensureSurface(frameSurface, targetW, targetH);
  if (!frameSurface || !built) return;
  const frameContext = frameSurface.context;
  frameContext.clearRect(0, 0, targetW, targetH);
  frameContext.globalCompositeOperation = "source-over";
  frameContext.drawImage(video, 0, 0, targetW, targetH);
  if (input.refined?.rgb && input.masks.length > 0) {
    paintRefinedRgb(frameContext, input.refined, sourceWidth, sourceHeight, targetW, targetH);
  }
  frameContext.globalCompositeOperation = "destination-in";
  if (built.isFullFrame) {
    frameContext.drawImage(built.canvas, 0, 0, built.canvas.width, built.canvas.height, 0, 0, targetW, targetH);
  } else {
    const box = letterboxRect(sourceWidth, sourceHeight, 512);
    frameContext.drawImage(built.canvas, box.x, box.y, box.width, box.height, 0, 0, targetW, targetH);
  }
  frameContext.globalCompositeOperation = "source-over";

  if (input.background.kind === "solid") {
    context.fillStyle = input.background.hex;
    context.fillRect(0, 0, drawWidth, drawHeight);
  } else {
    paintChecker(context, drawWidth, drawHeight);
  }
  context.drawImage(frameSurface.canvas, 0, 0, drawWidth, drawHeight);
}
