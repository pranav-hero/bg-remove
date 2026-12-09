import type { Rational } from "./clip";

export type OutputFormat =
  | "prores4444"
  | "prores4444xq"
  | "png16"
  | "tiff16"
  | "exr16"
  | "matte-seq"
  | "matte-mov"
  | "prores422hq"
  | "h264"
  | "h265"
  | "webm";

export type ExportScope = "per-object" | "combined";

export interface OutputTemplateVars {
  clip: string;
  object: string;
  format: string;
  date?: string;
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
  const base = cleaned || "untitled";
  return WINDOWS_RESERVED.test(base) ? `_${base}` : base;
}

export function formatOutputName(template: string, vars: OutputTemplateVars): string {
  const date = vars.date ?? new Date().toISOString().slice(0, 10);
  const replaced = template
    .replaceAll("{clip}", sanitizeSegment(vars.clip))
    .replaceAll("{object}", sanitizeSegment(vars.object))
    .replaceAll("{format}", sanitizeSegment(vars.format))
    .replaceAll("{date}", sanitizeSegment(date));
  return sanitizeSegment(replaced);
}

export function resolveUniquePath(targetPath: string, exists: (path: string) => boolean): string {
  if (!exists(targetPath)) return targetPath;
  const slash = Math.max(targetPath.lastIndexOf("/"), targetPath.lastIndexOf("\\"));
  const dir = slash >= 0 ? targetPath.slice(0, slash) : "";
  const file = slash >= 0 ? targetPath.slice(slash + 1) : targetPath;
  const dot = file.lastIndexOf(".");
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : "";
  const sep = targetPath.includes("\\") ? "\\" : "/";
  let suffix = 2;
  while (suffix < 10_000) {
    const candidate = dir ? `${dir}${sep}${stem}-${suffix}${ext}` : `${stem}-${suffix}${ext}`;
    if (!exists(candidate)) return candidate;
    suffix += 1;
  }
  return dir ? `${dir}${sep}${stem}-${Date.now()}${ext}` : `${stem}-${Date.now()}${ext}`;
}

export function resolveScopedObjectLabel(scope: ExportScope, objectName?: string): string {
  if (scope === "combined") return "combined";
  return sanitizeSegment(objectName || "object");
}

export function timecodeToStartFrame(timecode: string | null | undefined, fps: Rational): number {
  if (!timecode) return 0;
  const parts = timecode.split(/[:;]/).map((part) => Number(part));
  if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value) || value < 0)) return 0;
  const [hours, minutes, seconds, frames] = parts as [number, number, number, number];
  const nominal = Math.max(1, Math.round(fps.num / Math.max(1, fps.den)));
  return ((hours * 3600 + minutes * 60 + seconds) * nominal) + frames;
}
