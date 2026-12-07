import { letterboxRect } from "@shared/geometry";
import type { BrushStroke, MaskCandidate, PromptBox } from "@shared/selection";

interface CachedOffscreen {
  canvas: OffscreenCanvas;
  context: OffscreenCanvasRenderingContext2D;
  image: ImageData;
  width: number;
  height: number;
}

let overlayCache: CachedOffscreen | null = null;

function acquireOffscreen(width: number, height: number): CachedOffscreen | null {
  if (overlayCache && overlayCache.width === width && overlayCache.height === height) {
    overlayCache.image.data.fill(0);
    return overlayCache;
  }
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(width, height);
  overlayCache = { canvas, context, image, width, height };
  return overlayCache;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const num = Number.parseInt(clean.length === 3 ? clean.replace(/(.)/g, "$1$1") : clean, 16);
  if (Number.isNaN(num)) return [56, 189, 248];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function candidateCrop(
  candidate: MaskCandidate,
  sourceWidth: number,
  sourceHeight: number,
): { x: number; y: number; width: number; height: number } {
  const box = letterboxRect(sourceWidth, sourceHeight, 512);
  const scale = candidate.width / 512;
  return {
    x: box.x * scale,
    y: box.y * scale,
    width: Math.max(1, box.width * scale),
    height: Math.max(1, box.height * scale),
  };
}

export function drawMaskOverlay(
  context: CanvasRenderingContext2D,
  candidate: MaskCandidate,
  drawWidth: number,
  drawHeight: number,
  color: string,
  fillAlpha: number,
  sourceWidth: number,
  sourceHeight: number,
  edgeAlpha = 235,
): void {
  const { mask, width, height } = candidate;
  const cached = acquireOffscreen(width, height);
  if (!cached) return;
  const [r, g, b] = hexToRgb(color);
  const pixels = cached.image.data;
  const fillByte = Math.round(fillAlpha * 255);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const idx = row + x;
      if ((mask[idx] ?? 0) < 128) continue;
      const edge =
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1 ||
        (mask[idx - 1] ?? 0) < 128 ||
        (mask[idx + 1] ?? 0) < 128 ||
        (mask[idx - width] ?? 0) < 128 ||
        (mask[idx + width] ?? 0) < 128;
      const p = idx * 4;
      pixels[p] = r;
      pixels[p + 1] = g;
      pixels[p + 2] = b;
      pixels[p + 3] = edge ? edgeAlpha : fillByte;
    }
  }
  cached.context.putImageData(cached.image, 0, 0);
  const crop = candidateCrop(candidate, sourceWidth, sourceHeight);
  context.save();
  context.imageSmoothingEnabled = true;
  context.drawImage(cached.canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, drawWidth, drawHeight);
  context.restore();
}

export function drawMaskMatte(
  context: CanvasRenderingContext2D,
  candidate: MaskCandidate,
  drawWidth: number,
  drawHeight: number,
  sourceWidth: number,
  sourceHeight: number,
  color: string,
): void {
  const { mask, width, height } = candidate;
  const cached = acquireOffscreen(width, height);
  if (!cached) return;
  const [r, g, b] = hexToRgb(color);
  const pixels = cached.image.data;
  for (let i = 0; i < mask.length; i += 1) {
    const value = mask[i] ?? 0;
    if (value === 0) continue;
    const p = i * 4;
    pixels[p] = r;
    pixels[p + 1] = g;
    pixels[p + 2] = b;
    pixels[p + 3] = value;
  }
  cached.context.putImageData(cached.image, 0, 0);
  const crop = candidateCrop(candidate, sourceWidth, sourceHeight);
  context.save();
  context.imageSmoothingEnabled = true;
  context.drawImage(cached.canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, drawWidth, drawHeight);
  context.restore();
}

export function drawBoxDraft(
  context: CanvasRenderingContext2D,
  box: PromptBox,
  sourceWidth: number,
  sourceHeight: number,
  drawWidth: number,
  drawHeight: number,
): void {
  const sx = drawWidth / Math.max(1, sourceWidth);
  const sy = drawHeight / Math.max(1, sourceHeight);
  const x = Math.min(box.x1, box.x2) * sx;
  const y = Math.min(box.y1, box.y2) * sy;
  const w = Math.abs(box.x2 - box.x1) * sx;
  const h = Math.abs(box.y2 - box.y1) * sy;
  context.save();
  context.fillStyle = "rgba(56, 189, 248, 0.1)";
  context.fillRect(x, y, w, h);
  context.strokeStyle = "#38bdf8";
  context.lineWidth = 1.5;
  context.setLineDash([5, 3]);
  context.strokeRect(x, y, w, h);
  context.restore();
}

export function drawBrushDraft(
  context: CanvasRenderingContext2D,
  stroke: BrushStroke,
  sourceWidth: number,
  sourceHeight: number,
  drawWidth: number,
  drawHeight: number,
): void {
  if (stroke.points.length === 0) return;
  const sx = drawWidth / Math.max(1, sourceWidth);
  const sy = drawHeight / Math.max(1, sourceHeight);
  const radius = Math.max(1.5, stroke.radiusPx * ((sx + sy) * 0.5));
  context.save();
  context.strokeStyle = stroke.mode === "add" ? "rgba(34, 197, 94, 0.52)" : "rgba(244, 63, 94, 0.52)";
  context.fillStyle = stroke.mode === "add" ? "rgba(34, 197, 94, 0.52)" : "rgba(244, 63, 94, 0.52)";
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = radius * 2;
  if (stroke.points.length === 1) {
    const pt = stroke.points[0]!;
    context.beginPath();
    context.arc(pt.x * sx, pt.y * sy, radius, 0, Math.PI * 2);
    context.fill();
  } else {
    context.beginPath();
    const first = stroke.points[0]!;
    context.moveTo(first.x * sx, first.y * sy);
    for (let i = 1; i < stroke.points.length; i += 1) {
      const pt = stroke.points[i]!;
      context.lineTo(pt.x * sx, pt.y * sy);
    }
    context.stroke();
  }
  context.restore();
}

export function drawBrushCursor(
  context: CanvasRenderingContext2D,
  point: { x: number; y: number },
  radiusPx: number,
  mode: "add" | "erase",
  sourceWidth: number,
  sourceHeight: number,
  drawWidth: number,
  drawHeight: number,
): void {
  const sx = drawWidth / Math.max(1, sourceWidth);
  const sy = drawHeight / Math.max(1, sourceHeight);
  const radius = Math.max(2, radiusPx * ((sx + sy) * 0.5));
  const cx = point.x * sx;
  const cy = point.y * sy;
  context.save();
  context.beginPath();
  context.arc(cx, cy, radius, 0, Math.PI * 2);
  context.strokeStyle = mode === "add" ? "#22c55e" : "#f43f5e";
  context.lineWidth = 1.5;
  context.stroke();
  context.restore();
}

export function drawPromptPins(
  context: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number; label: number }>,
  sourceWidth: number,
  sourceHeight: number,
  drawWidth: number,
  drawHeight: number,
): void {
  if (points.length === 0) return;
  const sx = drawWidth / Math.max(1, sourceWidth);
  const sy = drawHeight / Math.max(1, sourceHeight);
  context.save();
  for (const pt of points) {
    const x = pt.x * sx;
    const y = pt.y * sy;
    const positive = pt.label !== 0;
    context.beginPath();
    context.arc(x, y, 6.5, 0, Math.PI * 2);
    context.fillStyle = positive ? "#16a34a" : "#e11d48";
    context.fill();
    context.lineWidth = 1.75;
    context.strokeStyle = "#ffffff";
    context.stroke();
    context.beginPath();
    context.moveTo(x - 2.6, y);
    context.lineTo(x + 2.6, y);
    if (positive) {
      context.moveTo(x, y - 2.6);
      context.lineTo(x, y + 2.6);
    }
    context.lineWidth = 1.5;
    context.strokeStyle = "#ffffff";
    context.stroke();
  }
  context.restore();
}
