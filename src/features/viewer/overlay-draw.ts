"use client";

import { letterboxRect } from "@shared/geometry";
import type { MaskCandidate, PromptBox, PromptPoint } from "@shared/selection";
import type { SelectionTool } from "@/lib/objects-store";

export interface DraftStroke {
  mode: "add" | "erase";
  radiusPx: number;
  points: Array<{ x: number; y: number }>;
}

export interface OverlayDrawInput {
  canvas: HTMLCanvasElement;
  video: HTMLVideoElement;
  container: HTMLDivElement;
  zoom: number;
  sourceWidth: number;
  sourceHeight: number;
  toolMode: SelectionTool;
  brushSize: number;
  points: PromptPoint[];
  box: PromptBox | null;
  draftBox: PromptBox | null;
  draftStroke: DraftStroke | null;
  hoverMask: MaskCandidate | null;
  cursor: { x: number; y: number } | null;
  showPrompts: boolean;
}

interface ImageSurface {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  image: ImageData;
}

let hoverSurface: ImageSurface | null = null;

function ensureImageSurface(width: number, height: number): ImageSurface | null {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  if (hoverSurface && hoverSurface.canvas.width === w && hoverSurface.canvas.height === h) {
    hoverSurface.image.data.fill(0);
    return hoverSurface;
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(w, h);
  hoverSurface = { canvas, context, image };
  return hoverSurface;
}

function drawHoverMask(
  context: CanvasRenderingContext2D,
  candidate: MaskCandidate,
  sourceWidth: number,
  sourceHeight: number,
  drawWidth: number,
  drawHeight: number,
): void {
  const surface = ensureImageSurface(candidate.width, candidate.height);
  if (!surface) return;
  const data = surface.image.data;
  const mask = candidate.mask;
  const mw = candidate.width;
  const mh = candidate.height;
  for (let y = 0; y < mh; y += 1) {
    const row = y * mw;
    for (let x = 0; x < mw; x += 1) {
      const idx = row + x;
      if ((mask[idx] ?? 0) < 128) continue;
      const edge =
        x === 0 ||
        x === mw - 1 ||
        y === 0 ||
        y === mh - 1 ||
        (mask[idx - 1] ?? 0) < 128 ||
        (mask[idx + 1] ?? 0) < 128 ||
        (mask[idx - mw] ?? 0) < 128 ||
        (mask[idx + mw] ?? 0) < 128;
      const p = idx * 4;
      data[p] = 56;
      data[p + 1] = 189;
      data[p + 2] = 248;
      data[p + 3] = edge ? 210 : 72;
    }
  }
  surface.context.putImageData(surface.image, 0, 0);
  const box = letterboxRect(sourceWidth, sourceHeight, 512);
  context.save();
  context.drawImage(surface.canvas, box.x, box.y, box.width, box.height, 0, 0, drawWidth, drawHeight);
  context.restore();
}

function drawPointMarker(context: CanvasRenderingContext2D, x: number, y: number, positive: boolean): void {
  context.save();
  context.beginPath();
  context.arc(x, y, 6.5, 0, Math.PI * 2);
  context.fillStyle = positive ? "#10b981" : "#f43f5e";
  context.fill();
  context.lineWidth = 1.75;
  context.strokeStyle = "#ffffff";
  context.stroke();
  context.beginPath();
  context.moveTo(x - 3, y);
  context.lineTo(x + 3, y);
  if (positive) {
    context.moveTo(x, y - 3);
    context.lineTo(x, y + 3);
  }
  context.lineWidth = 1.6;
  context.strokeStyle = "#ffffff";
  context.stroke();
  context.restore();
}

function drawPromptBox(
  context: CanvasRenderingContext2D,
  rect: PromptBox,
  sx: number,
  sy: number,
  dashed: boolean,
): void {
  const x = Math.min(rect.x1, rect.x2) * sx;
  const y = Math.min(rect.y1, rect.y2) * sy;
  const w = Math.abs(rect.x2 - rect.x1) * sx;
  const h = Math.abs(rect.y2 - rect.y1) * sy;
  if (w < 2 || h < 2) return;
  context.save();
  context.fillStyle = "rgba(56, 189, 248, 0.10)";
  context.fillRect(x, y, w, h);
  context.lineWidth = 1.75;
  context.strokeStyle = "#38bdf8";
  if (dashed) context.setLineDash([5, 4]);
  context.strokeRect(x, y, w, h);
  context.restore();
}

export function drawSelectionOverlay(input: OverlayDrawInput): void {
  const { canvas, video, container, sourceWidth, sourceHeight } = input;
  const rect = container.getBoundingClientRect();
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0 || rect.width <= 0 || rect.height <= 0 || sourceWidth <= 0 || sourceHeight <= 0) {
    canvas.style.display = "none";
    return;
  }
  const base = Math.min(rect.width / vw, rect.height / vh);
  const scale = base * input.zoom;
  const drawWidth = vw * scale;
  const drawHeight = vh * scale;
  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.round(drawWidth * dpr);
  const targetH = Math.round(drawHeight * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  canvas.style.display = "block";
  canvas.style.left = video.style.left;
  canvas.style.top = video.style.top;
  canvas.style.width = video.style.width;
  canvas.style.height = video.style.height;

  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, drawWidth, drawHeight);

  const sx = drawWidth / sourceWidth;
  const sy = drawHeight / sourceHeight;

  if (input.hoverMask && input.toolMode === "select") {
    drawHoverMask(context, input.hoverMask, sourceWidth, sourceHeight, drawWidth, drawHeight);
  }
  if (input.showPrompts) {
    if (input.box) drawPromptBox(context, input.box, sx, sy, false);
    for (const pt of input.points) {
      drawPointMarker(context, pt.x * sx, pt.y * sy, pt.label === 1);
    }
  }
  if (input.draftBox) {
    drawPromptBox(context, input.draftBox, sx, sy, true);
  }
  if (input.draftStroke && input.draftStroke.points.length > 0) {
    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = Math.max(2, input.draftStroke.radiusPx * 2 * sx);
    context.strokeStyle = input.draftStroke.mode === "add" ? "rgba(16, 185, 129, 0.45)" : "rgba(244, 63, 94, 0.45)";
    context.beginPath();
    const first = input.draftStroke.points[0]!;
    context.moveTo(first.x * sx, first.y * sy);
    for (let i = 1; i < input.draftStroke.points.length; i += 1) {
      const pt = input.draftStroke.points[i]!;
      context.lineTo(pt.x * sx, pt.y * sy);
    }
    if (input.draftStroke.points.length === 1) context.lineTo(first.x * sx + 0.01, first.y * sy);
    context.stroke();
    context.restore();
  }
  if (input.cursor && input.toolMode !== "select") {
    const r = Math.max(3, input.brushSize * sx);
    context.save();
    context.beginPath();
    context.arc(input.cursor.x * sx, input.cursor.y * sy, r, 0, Math.PI * 2);
    context.lineWidth = 1.5;
    context.strokeStyle = input.toolMode === "brush-add" ? "#10b981" : "#f43f5e";
    context.fillStyle = input.toolMode === "brush-add" ? "rgba(16, 185, 129, 0.14)" : "rgba(244, 63, 94, 0.14)";
    context.fill();
    context.stroke();
    context.restore();
  }
}
