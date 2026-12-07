import { BACKGROUND_PRESETS } from "@shared/background";
import type { JobRecord } from "@shared/job";
import type { OutputFormat } from "@shared/output-naming";
import { request } from "@/lib/ipc";

export const EXPORT_FORMATS: Array<{ value: OutputFormat; label: string }> = [
  { value: "prores4444", label: "ProRes 4444 + Alpha (.mov)" },
  { value: "prores4444xq", label: "ProRes 4444 XQ + Alpha (.mov)" },
  { value: "png16", label: "PNG 16-bit RGBA Sequence" },
  { value: "matte-mov", label: "Matte Only (.mov)" },
  { value: "h264", label: "Composite MP4 (H.264)" },
  { value: "prores422hq", label: "Composite ProRes 422 HQ (.mov)" },
];

export const BACKGROUND_SWATCHES = [
  { label: "Black", hex: BACKGROUND_PRESETS.black },
  { label: "White", hex: BACKGROUND_PRESETS.white },
  { label: "Green", hex: BACKGROUND_PRESETS.green },
  { label: "Blue", hex: BACKGROUND_PRESETS.blue },
];

export function formatDescription(format: OutputFormat): string {
  if (format === "prores4444" || format === "prores4444xq") return "Straight alpha is embedded cleanly in the .mov.";
  if (format === "png16") return "16-bit RGBA images are written sequentially to a folder.";
  if (format === "matte-mov") return "Grayscale matte: white subject, black background.";
  return "Composited over your selected background color.";
}

export interface ClipExportStatus {
  clipId: string;
  job: JobRecord | null;
  lastOutput: { path: string; bytes: number } | null;
}

export async function fetchClipExportStatus(clipId: string): Promise<ClipExportStatus> {
  const jobsRes = await request("jobs:list", {});
  const clipJobs = (jobsRes.jobs as JobRecord[]).filter(
    (j) => j.clipId === clipId && (j.type === "process" || j.type === "render"),
  );
  const job = clipJobs.find((j) => j.state === "running" || j.state === "queued" || j.state === "paused") ?? clipJobs[0] ?? null;
  const doneJob = clipJobs.find((j) => j.state === "done");
  if (!doneJob) return { clipId, job, lastOutput: null };
  const outRes = await request("outputs:list", { jobId: doneJob.id });
  const latest = (outRes.outputs as Array<{ path: string; bytes: number }>)[0];
  return { clipId, job, lastOutput: latest ? { path: latest.path, bytes: latest.bytes } : null };
}
