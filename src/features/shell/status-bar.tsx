"use client";

import { useCallback, useEffect, useState } from "react";
import { request, useIpcEvent } from "@/lib/ipc";
import { useAppStore } from "@/lib/store";

interface QueueStatus {
  active: number;
  failed: number;
}

export function StatusBar() {
  const clips = useAppStore((state) => state.clips);
  const importing = useAppStore((state) => state.importing);
  const readyProxies = clips.filter((clip) => clip.proxyState === "ready").length;
  const [queue, setQueue] = useState<QueueStatus>({ active: 0, failed: 0 });

  const refreshQueue = useCallback(() => {
    void request("jobs:list", {})
      .then((result) => {
        const jobs = (result.jobs as Array<{ state: string }>) ?? [];
        setQueue({
          active: jobs.filter((job) => job.state === "queued" || job.state === "running" || job.state === "paused").length,
          failed: jobs.filter((job) => job.state === "failed").length,
        });
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshQueue();
  }, [refreshQueue]);

  useIpcEvent("jobs:changed", refreshQueue);

  const queueLabel =
    queue.active > 0 ? `${queue.active} job${queue.active === 1 ? "" : "s"} in queue` : "queue idle";

  return (
    <footer className="text-muted-foreground flex h-7 shrink-0 items-center gap-3 overflow-hidden border-t px-3 text-[10px] whitespace-nowrap tabular-nums">
      <span>
        {clips.length} clip{clips.length === 1 ? "" : "s"}
      </span>
      <span>
        {readyProxies}/{clips.length} proxies ready
      </span>
      <span className={queue.active > 0 ? "text-foreground" : undefined}>{queueLabel}</span>
      {queue.failed > 0 ? <span className="text-destructive">{queue.failed} failed</span> : null}
      {importing > 0 ? <span className="text-foreground">importing {importing}</span> : null}
    </footer>
  );
}
