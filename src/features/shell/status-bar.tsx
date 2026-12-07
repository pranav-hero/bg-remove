"use client";

import { useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";

export function StatusBar() {
  const clips = useAppStore((state) => state.clips);
  const importing = useAppStore((state) => state.importing);
  const tracking = useObjectsStore((state) => state.tracking);

  return (
    <footer className="text-muted-foreground flex h-7 shrink-0 items-center gap-3 overflow-hidden border-t px-3 text-[10px] whitespace-nowrap tabular-nums">
      <span>
        {clips.length} clip{clips.length === 1 ? "" : "s"}
      </span>
      {importing > 0 ? <span className="text-foreground">Importing {importing}…</span> : null}
      {tracking ? (
        <span className="text-foreground">
          Tracking {tracking.completed}/{tracking.total} ({Math.round((tracking.completed / Math.max(1, tracking.total)) * 100)}%)
        </span>
      ) : null}
    </footer>
  );
}
