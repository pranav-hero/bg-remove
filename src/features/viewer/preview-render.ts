import type { BackgroundSource } from "@shared/background";
import { letterboxRect } from "@shared/geometry";
import type { MaskCandidate } from "@shared/selection";
import type { DisplayMode } from "@/lib/store";
import { drawMaskMatte } from "./mask-overlay";

export interface PreviewMask {
  candidate: MaskCandidate;
  color: string;
}

export interface RefinedPreview {
  roi: { x: number; y: number; width: number; height: number };
  alpha: Float32Array;
}

export interface PreviewInput {
  mode: Exclude<DisplayMode, "source">;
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

function alphaCanvasAt(sourceWidth: number, sourceHeight: number): HTMLCanvasElement {
  const width = 512;
  const height = Math.max(1, Math.round((512 * sourceHeight) / sourceWidth));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function paintRefined(context: CanvasRenderingContext2D, refined: RefinedPreview, sourceWidth: number, sourceHeight: number): void {
  const { roi, alpha } = refined;
  if (roi.width <= 0 || roi.height <= 0 || alpha.length < roi.width * roi.height) return;
  const source = document.createElement("canvas");
  source.width = roi.width;
  source.height = roi.height;
  const sourceContext = source.getContext("2d");
  if (!sourceContext) return;
  const image = sourceContext.createImageData(roi.width, roi.height);
  for (let index = 0; index < roi.width * roi.height; index += 1) {
    const value = Math.max(0, Math.min(255, Math.round((alpha[index] ?? 0) * 255)));
    const pixel = index * 4;
    image.data[pixel] = 255;
    image.data[pixel + 1] = 255;
    image.data[pixel + 2] = 255;
    image.data[pixel + 3] = value;
  }
  sourceContext.putImageData(image, 0, 0);
  context.save();
  context.imageSmoothingEnabled = true;
  context.drawImage(source, roi.x, roi.y, roi.width, roi.height, 0, 0, sourceWidth, sourceHeight);
  context.restore();
}

function buildAlpha(sourceWidth: number, sourceHeight: number, masks: PreviewMask[], refined: RefinedPreview | null): HTMLCanvasElement {
  const alpha = alphaCanvasAt(sourceWidth, sourceHeight);
  const context = alpha.getContext("2d");
  if (!context) return alpha;
  const box = letterboxRect(sourceWidth, sourceHeight, 512);
  for (const item of masks) {
    const scale = item.candidate.width / 512;
    const offscreen = document.createElement("canvas");
    offscreen.width = item.candidate.width;
    offscreen.height = item.candidate.height;
    const offContext = offscreen.getContext("2d");
    if (!offContext) continue;
    const image = offContext.createImageData(item.candidate.width, item.candidate.height);
    for (let index = 0; index < item.candidate.mask.length; index += 1) {
      const value = item.candidate.mask[index] ?? 0;
      if (value === 0) continue;
      const pixel = index * 4;
      image.data[pixel] = 255;
      image.data[pixel + 1] = 255;
      image.data[pixel + 2] = 255;
      image.data[pixel + 3] = value;
    }
    offContext.putImageData(image, 0, 0);
    context.drawImage(
      offscreen,
      box.x * scale,
      box.y * scale,
      box.width * scale,
      box.height * scale,
      0,
      0,
      alpha.width,
      alpha.height,
    );
  }
  if (refined) paintRefined(context, refined, alpha.width, alpha.height);
  return alpha;
}

function paintChecker(context: CanvasRenderingContext2D, width: number, height: number): void {
  context.fillStyle = "#1b1b1b";
  context.fillRect(0, 0, width, height);
  const size = 10;
  context.fillStyle = "#2b2b2b";
  for (let y = 0; y < height; y += size) {
    for (let x = 0; x < width; x += size) {
      if (((x / size) | 0) % 2 === ((y / size) | 0) % 2) context.fillRect(x, y, size, size);
    }
  }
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
    canvas.style.width = `${drawWidth}px`;
    canvas.style.height = `${drawHeight}px`;
  }
  canvas.style.left = video.style.left;
  canvas.style.top = video.style.top;
  canvas.style.width = video.style.width;
  canvas.style.height = video.style.height;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, drawWidth, drawHeight);

  if (mode === "matte" || mode === "mask") {
    context.fillStyle = "#000000";
    context.fillRect(0, 0, drawWidth, drawHeight);
    for (const item of input.masks) {
      drawMaskMatte(context, item.candidate, drawWidth, drawHeight, sourceWidth, sourceHeight, mode === "matte" ? "#ffffff" : item.color);
    }
    return;
  }

  const alpha = buildAlpha(sourceWidth, sourceHeight, input.masks, input.refined);
  const frame = document.createElement("canvas");
  frame.width = targetW;
  frame.height = targetH;
  const frameContext = frame.getContext("2d");
  if (!frameContext) return;
  frameContext.drawImage(video, 0, 0, targetW, targetH);
  frameContext.globalCompositeOperation = "destination-in";
  frameContext.drawImage(alpha, 0, 0, targetW, targetH);
  frameContext.globalCompositeOperation = "source-over";

  if (mode === "cutout") {
    paintChecker(context, drawWidth, drawHeight);
  } else if (input.background.kind === "solid") {
    context.fillStyle = input.background.hex;
    context.fillRect(0, 0, drawWidth, drawHeight);
  } else {
    paintChecker(context, drawWidth, drawHeight);
  }
  context.drawImage(frame, 0, 0, drawWidth, drawHeight);
}
