export type JobType = "render" | "process";
export type JobState = "queued" | "running" | "paused" | "done" | "failed" | "canceled" | "interrupted";

export interface JobProgressInfo {
  jobId: string;
  stage: string;
  frame: number;
  total: number;
  fps: number;
  etaSec: number;
  percent: number;
}

export interface JobRecord {
  id: string;
  type: JobType;
  clipId: string | null;
  state: JobState;
  priority: number;
  params: Record<string, unknown>;
  progress: number;
  error: string | null;
  created: string;
  started: string | null;
  finished: string | null;
}

export type OutputKind = "prores4444" | "png" | "tiff" | "exr" | "matte" | "composite" | "h264" | "webm";

export interface OutputRecord {
  id: string;
  jobId: string;
  path: string;
  kind: OutputKind;
  bytes: number;
  verified: boolean;
  created: string;
}
