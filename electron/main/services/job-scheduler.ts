import type { JobProgressInfo, JobRecord, JobType } from "../../../shared/job";
import { createJob, getJob, listJobs, listRunnableJobs, markInterruptedJobs, updateJob } from "./job-repository";

export interface SleepBlocker {
  start(): number;
  stop(id: number): void;
}

export type JobRunner = (
  job: JobRecord,
  signal: AbortSignal,
  report: (progress: Omit<JobProgressInfo, "jobId">) => void,
) => Promise<void>;

export class JobScheduler {
  private runningId: string | null = null;
  private controller: AbortController | null = null;
  private blockerId: number | null = null;
  private lastEmitMs = 0;
  private emaFps = 0;
  private batchCompleted = 0;
  private batchFailed = 0;

  constructor(
    private runner: JobRunner,
    private hooks?: {
      sleepBlocker?: SleepBlocker;
      onJobsChanged?: () => void;
      onProgress?: (info: JobProgressInfo) => void;
      onBatchDone?: (summary: { completed: number; failed: number }) => void;
    },
  ) {}

  get activeJobId(): string | null {
    return this.runningId;
  }

  get sleepBlocked(): boolean {
    return this.blockerId !== null;
  }

  recoverOnLaunch(autoResume = false): void {
    markInterruptedJobs(["render", "process"]);
    if (autoResume) {
      for (const job of listJobs(100)) {
        if (job.state === "interrupted") {
          updateJob(job.id, { state: "queued", error: null });
        }
      }
      this.kick();
    }
    this.hooks?.onJobsChanged?.();
  }

  enqueue(type: JobType, clipId: string | null, params: Record<string, unknown>, priority = 0): JobRecord {
    const job = createJob(type, clipId, params, priority);
    this.hooks?.onJobsChanged?.();
    this.kick();
    return job;
  }

  pause(id: string): void {
    const job = getJob(id);
    if (!job) return;
    if (this.runningId === id && this.controller) {
      this.controller.abort("paused");
    }
    updateJob(id, { state: "paused" });
    this.hooks?.onJobsChanged?.();
  }

  resume(id: string): void {
    const job = getJob(id);
    if (!job || (job.state !== "paused" && job.state !== "interrupted")) return;
    updateJob(id, { state: "queued", error: null });
    this.hooks?.onJobsChanged?.();
    this.kick();
  }

  cancel(id: string): void {
    const job = getJob(id);
    if (!job) return;
    if (this.runningId === id && this.controller) {
      this.controller.abort("canceled");
    }
    updateJob(id, { state: "canceled" });
    this.hooks?.onJobsChanged?.();
  }

  retry(id: string): void {
    const job = getJob(id);
    if (!job || (job.state !== "failed" && job.state !== "canceled" && job.state !== "interrupted")) return;
    updateJob(id, { state: "queued", progress: 0, error: null });
    this.hooks?.onJobsChanged?.();
    this.kick();
  }

  kick(): void {
    if (this.runningId) return;
    const next = listRunnableJobs()[0];
    if (!next) {
      this.releaseBlocker();
      if (this.batchCompleted > 0 || this.batchFailed > 0) {
        this.hooks?.onBatchDone?.({ completed: this.batchCompleted, failed: this.batchFailed });
        this.batchCompleted = 0;
        this.batchFailed = 0;
      }
      return;
    }
    this.acquireBlocker();
    this.runningId = next.id;
    this.controller = new AbortController();
    this.emaFps = 0;
    this.lastEmitMs = 0;
    updateJob(next.id, { state: "running", error: null });
    this.hooks?.onJobsChanged?.();
    void this.execute(next, this.controller);
  }

  private async execute(job: JobRecord, controller: AbortController): Promise<void> {
    try {
      await this.runner(job, controller.signal, (p) => {
        const now = performance.now();
        if (now - this.lastEmitMs < 250 && p.frame < p.total) return;
        this.lastEmitMs = now;
        this.emaFps = this.emaFps === 0 ? p.fps : this.emaFps * 0.7 + p.fps * 0.3;
        const etaSec = this.emaFps > 0 ? Math.max(0, (p.total - p.frame) / this.emaFps) : p.etaSec;
        updateJob(job.id, { progress: p.percent });
        this.hooks?.onProgress?.({ jobId: job.id, ...p, fps: this.emaFps, etaSec });
      });
      const current = getJob(job.id);
      if (current?.state === "running") {
        updateJob(job.id, { state: "done", progress: 1 });
        this.batchCompleted += 1;
      }
    } catch (error) {
      const current = getJob(job.id);
      if (current?.state === "running") {
        const reason = controller.signal.aborted ? String(controller.signal.reason) : "";
        if (reason === "paused") {
          updateJob(job.id, { state: "paused" });
        } else if (reason === "canceled") {
          updateJob(job.id, { state: "canceled" });
        } else {
          updateJob(job.id, { state: "failed", error: error instanceof Error ? error.message : String(error) });
          this.batchFailed += 1;
        }
      }
    } finally {
      this.runningId = null;
      this.controller = null;
      this.hooks?.onJobsChanged?.();
      this.kick();
    }
  }

  private acquireBlocker(): void {
    if (this.blockerId === null && this.hooks?.sleepBlocker) {
      this.blockerId = this.hooks.sleepBlocker.start();
    }
  }

  private releaseBlocker(): void {
    if (this.blockerId !== null && this.hooks?.sleepBlocker) {
      this.hooks.sleepBlocker.stop(this.blockerId);
      this.blockerId = null;
    }
  }
}
