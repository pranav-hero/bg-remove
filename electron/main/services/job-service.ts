import { Notification, powerSaveBlocker } from "electron";
import { AppError } from "../../../shared/app-error";
import { contracts } from "../../../shared/ipc-contracts";
import type { JobType } from "../../../shared/job";
import type { IpcRouter } from "../ipc-router";
import { engineSupervisor } from "./engine-supervisor";
import { broadcastEvent } from "./events";
import {
  assertTrackedMasks,
  clipForJob,
  needsTracking,
  readRenderParams,
  recordOutputs,
  renderForJob,
  trackForRender,
} from "./render-jobs";
import { JobScheduler } from "./job-scheduler";
import { getSettings } from "./settings";
import { listClips } from "./clips";
import { getPaths } from "./paths";
import { enforceCacheLimit } from "./cache-manager";
import { patchClip } from "./clip-repository";
import { listAllOutputs, listJobs, listOutputs } from "./job-repository";

function enforceCacheLimitNow(protectedClipId: string | null): void {
  const settings = getSettings();
  const limitBytes = Math.max(1, settings.cacheLimitGB) * 1024 * 1024 * 1024;
  const oldestFirst = listClips().map((clip) => clip.id);
  const result = enforceCacheLimit(
    getPaths().cache,
    limitBytes,
    oldestFirst,
    new Set(protectedClipId ? [protectedClipId] : []),
  );
  for (const id of result.evictedClipIds) {
    patchClip(id, { proxyState: "none", proxyPath: null, proxyError: null });
  }
  if (result.freedBytes > 0) broadcastEvent("clips:changed", {});
}

const scheduler = new JobScheduler(
  async (job, signal, report) => {
    try {
      await engineSupervisor.ensureStarted();
      const params = readRenderParams(job.params);
      const { probe, objects } = clipForJob(params);
      report({ stage: job.type, frame: 0, total: 1, fps: 0, etaSec: 0, percent: 0 });
      if (job.type === "process") {
        const trackNeeded = await needsTracking(params, objects);
        if (trackNeeded) {
          await trackForRender(
            params,
            probe,
            objects,
            (values) => report({ ...values, percent: values.percent * 0.45 }),
            signal,
          );
          patchClip(params.clipId, { status: "tracked" });
          broadcastEvent("clips:changed", {});
        }
        if (signal.aborted) throw new AppError("E_CANCELED", "job aborted", false);
        patchClip(params.clipId, { status: "rendering" });
        broadcastEvent("clips:changed", {});
        const base = trackNeeded ? 0.45 : 0;
        const scale = trackNeeded ? 0.55 : 1;
        const outcomes = await renderForJob(
          params,
          (values) => report({ ...values, percent: base + values.percent * scale }),
          signal,
        );
        recordOutputs(job.id, params, outcomes);
      } else {
        await assertTrackedMasks(params, objects);
        patchClip(params.clipId, { status: "rendering" });
        broadcastEvent("clips:changed", {});
        const outcomes = await renderForJob(params, report, signal);
        recordOutputs(job.id, params, outcomes);
      }
      enforceCacheLimitNow(params.clipId);
      patchClip(params.clipId, { status: "done" });
      broadcastEvent("clips:changed", {});
      if (signal.aborted) throw new AppError("E_CANCELED", "job aborted", false);
      report({ stage: "done", frame: 1, total: 1, fps: 1, etaSec: 0, percent: 1 });
    } catch (error) {
      if (job.clipId) {
        patchClip(job.clipId, { status: signal.aborted ? "new" : "failed" });
        broadcastEvent("clips:changed", {});
      }
      throw error;
    }
  },
  {
    sleepBlocker: {
      start: () => powerSaveBlocker.start("prevent-app-suspension"),
      stop: (id) => {
        if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);
      },
    },
    onJobsChanged: () => broadcastEvent("jobs:changed", {}),
    onProgress: (info) => broadcastEvent("jobs:progress", info),
    onBatchDone: ({ completed, failed }) => {
      if (!Notification.isSupported()) return;
      new Notification({
        title: "BG Remover",
        body: `Queue finished: ${completed} completed${failed > 0 ? `, ${failed} failed` : ""}.`,
      }).show();
    },
  },
);

export function registerJobRoutes(router: IpcRouter): void {
  router.register("jobs:list", contracts["jobs:list"].input, contracts["jobs:list"].output, () => ({
    jobs: listJobs(100),
  }));

  router.register(
    "jobs:enqueue",
    contracts["jobs:enqueue"].input,
    contracts["jobs:enqueue"].output,
    (input: { type: JobType; clipId: string | null; params: Record<string, unknown>; priority: number }) => {
      const job = scheduler.enqueue(input.type, input.clipId, input.params, input.priority);
      if (input.clipId) {
        patchClip(input.clipId, { status: "queued" });
        broadcastEvent("clips:changed", {});
      }
      return { job };
    },
  );

  router.register(
    "jobs:control",
    contracts["jobs:control"].input,
    contracts["jobs:control"].output,
    (input: { id: string; action: "pause" | "resume" | "cancel" | "retry" }) => {
      if (input.action === "pause") scheduler.pause(input.id);
      else if (input.action === "resume") scheduler.resume(input.id);
      else if (input.action === "cancel") scheduler.cancel(input.id);
      else scheduler.retry(input.id);
      return { ok: true };
    },
  );

  router.register("outputs:list", contracts["outputs:list"].input, contracts["outputs:list"].output, (input: { jobId?: string | null }) => ({
    outputs: input.jobId ? listOutputs(input.jobId) : listAllOutputs(),
  }));
}

let started = false;

export function startJobRuntime(): void {
  if (started) return;
  started = true;
  scheduler.recoverOnLaunch();
  scheduler.kick();
}
