import { letterboxRect } from "@shared/geometry";
import type { MaskCandidate, PromptBox } from "@shared/selection";

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const num = Number.parseInt(clean.length === 3 ? clean.replace(/(.)/g, "$1$1") : clean, 16);
  if (Number.isNaN(num)) return [56, 189, 248];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function candidateCrop(candidate: MaskCandidate, sourceWidth: number, sourceHeight: number): { x: number; y: number; width: number; height: number } {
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
): void {
  const { mask, width, height } = candidate;
  const offscreen = new OffscreenCanvas(width, height);
  const offCtx = offscreen.getContext("2d");
  if (!offCtx) return;
  const imgData = offCtx.createImageData(width, height);
  const [r, g, b] = hexToRgb(color);
  const pixels = imgData.data;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const on = (mask[idx] ?? 0) >= 128;
      if (!on) continue;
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
      pixels[p + 3] = edge ? 235 : Math.round(fillAlpha * 255);
    }
  }
  offCtx.putImageData(imgData, 0, 0);
  const crop = candidateCrop(candidate, sourceWidth, sourceHeight);
  context.save();
  context.imageSmoothingEnabled = true;
  context.drawImage(offscreen, crop.x, crop.y, crop.width, crop.height, 0, 0, drawWidth, drawHeight);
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
  const offscreen = new OffscreenCanvas(width, height);
  const offCtx = offscreen.getContext("2d");
  if (!offCtx) return;
  const imgData = offCtx.createImageData(width, height);
  const [r, g, b] = hexToRgb(color);
  const pixels = imgData.data;
  for (let i = 0; i < mask.length; i += 1) {
    const value = mask[i] ?? 0;
    if (value === 0) continue;
    const p = i * 4;
    pixels[p] = r;
    pixels[p + 1] = g;
    pixels[p + 2] = b;
    pixels[p + 3] = value;
  }
  offCtx.putImageData(imgData, 0, 0);
  const crop = candidateCrop(candidate, sourceWidth, sourceHeight);
  context.save();
  context.imageSmoothingEnabled = true;
  context.drawImage(offscreen, crop.x, crop.y, crop.width, crop.height, 0, 0, drawWidth, drawHeight);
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
  context.strokeStyle = "#38bdf8";
  context.lineWidth = 1.5;
  context.setLineDash([4, 3]);
  context.strokeRect(x, y, w, h);
  context.restore();
}
