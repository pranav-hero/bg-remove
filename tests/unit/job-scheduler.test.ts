import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { closeDatabase, openDatabase } from "../../electron/main/services/db";
import { listJobs, updateJob } from "../../electron/main/services/job-repository";
import { JobScheduler } from "../../electron/main/services/job-scheduler";

const dir = mkdtempSync(join(tmpdir(), "bgremover-jobs-"));
const dbFile = join(dir, "app.db");

describe("job scheduler & queue", () => {
  afterAll(() => {
    closeDatabase();
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs 3 queued jobs sequentially in priority/FIFO order and releases sleep blocker", async () => {
    openDatabase(dbFile);
    const order: string[] = [];
    let blockerStarts = 0;
    let blockerStops = 0;
    let releaseWait: (() => void) | null = null;
    const donePromise = new Promise<void>((resolve) => {
      releaseWait = resolve;
    });

    const scheduler = new JobScheduler(
      async (job, _signal, report) => {
        order.push(String(job.params.tag));
        report({ stage: "render", frame: 1, total: 1, fps: 10, etaSec: 0, percent: 1 });
        await new Promise((r) => setTimeout(r, 15));
      },
      {
        sleepBlocker: {
          start: () => {
            blockerStarts += 1;
            return 1;
          },
          stop: () => {
            blockerStops += 1;
          },
        },
        onBatchDone: () => releaseWait?.(),
      },
    );

    scheduler.enqueue("render", null, { tag: "first-low" }, 0);
    scheduler.enqueue("render", null, { tag: "second-high" }, 10);
    scheduler.enqueue("render", null, { tag: "third-low" }, 0);

    await donePromise;
    expect(order).toEqual(["first-low", "second-high", "third-low"]);
    expect(blockerStarts).toBe(1);
    expect(blockerStops).toBe(1);
    expect(scheduler.sleepBlocked).toBe(false);
  });

  it("marks running jobs interrupted on launch recovery and resumes", async () => {
    const scheduler = new JobScheduler(async () => {});
    const job = scheduler.enqueue("render", null, { tag: "crash-sim" }, 0);
    updateJob(job.id, { state: "running" });

    scheduler.recoverOnLaunch(false);
    expect(listJobs().find((j) => j.id === job.id)?.state).toBe("interrupted");

    scheduler.resume(job.id);
    await new Promise((r) => setTimeout(r, 40));
    expect(listJobs().find((j) => j.id === job.id)?.state).toBe("done");
  });
});
