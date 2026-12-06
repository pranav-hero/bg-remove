"use client";

import { useCallback, useEffect, useState } from "react";
import { Pause, Play, RotateCcw, X } from "lucide-react";
import type { JobProgressInfo, JobRecord } from "@shared/job";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { request, useIpcEvent } from "@/lib/ipc";

export function QueuePanel() {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [live, setLive] = useState<Record<string, JobProgressInfo>>({});

  const refresh = useCallback(() => {
    void request("jobs:list", {})
      .then((res) => setJobs((res.jobs as JobRecord[]) ?? []))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useIpcEvent("jobs:changed", () => refresh());
  useIpcEvent("jobs:progress", (payload) => {
    setLive((prev) => ({ ...prev, [payload.jobId]: payload }));
  });

  const control = (id: string, action: "pause" | "resume" | "cancel" | "retry") => {
    void request("jobs:control", { id, action }).then(() => refresh()).catch(() => undefined);
  };

  if (jobs.length === 0) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center p-4 text-center text-xs">
        No queued jobs yet.
      </div>
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-2 p-2">
        {jobs.map((job) => {
          const info = live[job.id];
          const percent = Math.round((info?.percent ?? job.progress) * 100);
          return (
            <div key={job.id} className="flex flex-col gap-1.5 rounded-md border p-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">
                  {job.type} · {String(job.params.outputName ?? job.clipId ?? job.id.slice(0, 6))}
                </span>
                <Badge variant={job.state === "failed" || job.state === "interrupted" ? "destructive" : "secondary"} className="h-4 px-1 text-[10px]">
                  {job.state}
                </Badge>
              </div>
              {job.state === "running" || job.state === "queued" ? <Progress value={percent} className="h-1.5" /> : null}
              {info && job.state === "running" ? (
                <div className="text-muted-foreground flex justify-between text-[10px] tabular-nums">
                  <span>{info.stage}</span>
                  <span>
                    {info.fps.toFixed(1)} fps · {Math.ceil(info.etaSec)}s
                  </span>
                </div>
              ) : null}
              {job.error ? <p className="text-destructive text-[10px]">{job.error}</p> : null}
              <div className="flex items-center gap-1">
                {job.state === "running" ? (
                  <Button variant="ghost" size="icon-xs" aria-label="Pause job" onClick={() => control(job.id, "pause")}>
                    <Pause className="size-3" />
                  </Button>
                ) : null}
                {job.state === "paused" || job.state === "interrupted" ? (
                  <Button variant="ghost" size="icon-xs" aria-label="Resume job" onClick={() => control(job.id, "resume")}>
                    <Play className="size-3" />
                  </Button>
                ) : null}
                {job.state === "failed" || job.state === "canceled" ? (
                  <Button variant="ghost" size="icon-xs" aria-label="Retry job" onClick={() => control(job.id, "retry")}>
                    <RotateCcw className="size-3" />
                  </Button>
                ) : null}
                {job.state === "queued" || job.state === "running" || job.state === "paused" ? (
                  <Button variant="ghost" size="icon-xs" aria-label="Cancel job" onClick={() => control(job.id, "cancel")}>
                    <X className="size-3" />
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}
