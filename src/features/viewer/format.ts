import type { Rational } from "@shared/clip";
import { formatTimecodeFromSeconds } from "@shared/frame-math";

export function formatTimecode(seconds: number, fps: Rational | undefined): string {
  if (!fps) return "00:00:00:00";
  return formatTimecodeFromSeconds(Math.max(0, seconds), fps);
}

export function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) return "0.0s";
  return `${seconds.toFixed(1)}s`;
}

export function formatRate(fps: Rational | undefined): string {
  if (!fps) return "-";
  const value = fps.num / fps.den;
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, "");
}

export function frameCountLabel(count: number): string {
  return `${count} frame${count === 1 ? "" : "s"}`;
}

export function seekTimeForFrame(frame: number, fps: Rational): number {
  return ((frame + 0.5) * fps.den) / fps.num;
}
