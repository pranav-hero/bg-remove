import { z } from "zod";

export const rationalSchema = z.object({ num: z.number().int().positive(), den: z.number().int().positive() });

export type Rational = { num: number; den: number };

export function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x || 1;
}

export function simplify(value: Rational): Rational {
  const divisor = gcd(value.num, value.den);
  return { num: value.num / divisor, den: value.den / divisor };
}

export function fpsToNumber(fps: Rational): number {
  return fps.num / fps.den;
}

export function frameToSeconds(frame: number, fps: Rational): number {
  return (frame * fps.den) / fps.num;
}

export function secondsToFrame(seconds: number, fps: Rational): number {
  return Math.round((seconds * fps.num) / fps.den);
}

export function seekSeconds(frame: number, fps: Rational): number {
  return ((frame + 0.5) * fps.den) / fps.num;
}

export function clampFrame(frame: number, frameCount: number): number {
  if (!Number.isFinite(frame)) return 0;
  return Math.min(Math.max(0, Math.round(frame)), Math.max(0, frameCount - 1));
}

export function normalizeRange(start: number, end: number, frameCount: number): { start: number; end: number } {
  const a = clampFrame(start, frameCount);
  const b = clampFrame(end, frameCount);
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

export function isStandardRate(fps: Rational): boolean {
  const value = fpsToNumber(fps);
  return STANDARD_RATES.some((rate) => Math.abs(rate.value - value) < 0.01);
}

export const STANDARD_RATES = [
  { label: "23.976", value: 24000 / 1001, fps: { num: 24000, den: 1001 } },
  { label: "24", value: 24, fps: { num: 24, den: 1 } },
  { label: "25", value: 25, fps: { num: 25, den: 1 } },
  { label: "29.97", value: 30000 / 1001, fps: { num: 30000, den: 1001 } },
  { label: "30", value: 30, fps: { num: 30, den: 1 } },
  { label: "50", value: 50, fps: { num: 50, den: 1 } },
  { label: "59.94", value: 60000 / 1001, fps: { num: 60000, den: 1001 } },
  { label: "60", value: 60, fps: { num: 60, den: 1 } },
  { label: "120", value: 120, fps: { num: 120, den: 1 } },
] as const;

export function conformRate(fps: Rational, tolerance = 0.02): { fps: Rational; conformed: boolean } {
  const value = fpsToNumber(fps);
  let best: (typeof STANDARD_RATES)[number] | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const rate of STANDARD_RATES) {
    const delta = Math.abs(rate.value - value) / rate.value;
    if (delta < bestDelta) {
      best = rate;
      bestDelta = delta;
    }
  }
  if (best && bestDelta <= tolerance) {
    return { fps: { ...best.fps }, conformed: bestDelta > 0.000001 };
  }
  return { fps: simplify(fps), conformed: false };
}

export function isDropFrame(fps: Rational): boolean {
  const value = fpsToNumber(fps);
  return Math.abs(value - 30000 / 1001) < 0.01 || Math.abs(value - 60000 / 1001) < 0.01;
}

function pad(value: number): string {
  return String(Math.floor(value)).padStart(2, "0");
}

export function timecodeFromFrame(frame: number, fps: Rational, dropFrame = isDropFrame(fps)): string {
  const nominal = Math.round(fpsToNumber(fps));
  let adjusted = Math.max(0, Math.round(frame));
  const separator = dropFrame ? ";" : ":";
  if (dropFrame) {
    const dropFrames = Math.round((fps.num / fps.den) * 0.066666);
    const framesPer10Minutes = Math.round((fps.num / fps.den) * 600);
    const framesPerMinute = nominal * 60 - dropFrames;
    const tenMinuteBlocks = Math.floor(adjusted / framesPer10Minutes);
    const remainder = adjusted % framesPer10Minutes;
    adjusted += dropFrames * 9 * tenMinuteBlocks;
    if (remainder > dropFrames) {
      adjusted += dropFrames * Math.floor((remainder - dropFrames) / framesPerMinute);
    }
  }
  const frames = adjusted % nominal;
  const totalSeconds = Math.floor(adjusted / nominal);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${separator}${pad(frames)}`;
}

export function formatTimecodeFromSeconds(seconds: number, fps: Rational, dropFrame = isDropFrame(fps)): string {
  return timecodeFromFrame(secondsToFrame(seconds, fps), fps, dropFrame);
}

export function parseTimecode(value: string, fps: Rational): number | null {
  const match = value.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[:;](\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const frames = Number(match[4]);
  const nominal = Math.round(fpsToNumber(fps));
  return ((hours * 3600 + minutes * 60 + seconds) * nominal + frames) | 0;
}
