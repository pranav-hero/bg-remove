"use client";

import type { ClipSummary } from "@shared/clip-dto";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/ipc";
import { useAppStore } from "@/lib/store";

export function ViewerEmptyState({ clip, buildingPercent }: { clip: ClipSummary | null; buildingPercent: number | null }) {
  return (
    <div className="text-muted-foreground flex max-w-sm flex-col items-center gap-2 p-6 text-center text-xs">
      <p className="text-sm font-medium">
        {clip ? (buildingPercent !== null ? `Preparing preview… ${buildingPercent}%` : "Preparing preview…") : "Import a clip to begin."}
      </p>
      {!clip ? <p className="opacity-70">Import, click your subject, then export with alpha.</p> : null}
      {clip?.proxyState === "failed" ? <p className="text-destructive">{clip.error ?? "Preview build failed."}</p> : null}
      {clip?.missing ? <p className="text-destructive">Source file moved or deleted.</p> : null}
      {clip && clip.proxyState !== "running" && clip.proxyState !== "queued" ? (
        <Button size="sm" variant="outline" onClick={() => void request("clips:prepare", { id: clip.id }).catch(() => undefined)}>
          Rebuild preview
        </Button>
      ) : null}
    </div>
  );
}

export function ViewerStatus({ zoom, displayRect }: { zoom: number; displayRect: { width: number; height: number } }) {
  const frame = useAppStore((state) => state.viewer.frame);
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  return (
    <div className="text-muted-foreground flex items-center justify-between px-3 py-1 text-[10px] tabular-nums">
      <span>
        zoom {Math.round(zoom * 100)}% · frame {frame + 1}/{Math.max(1, frameCount)}
      </span>
      <span>
        image rect {Math.round(displayRect.width)}×{Math.round(displayRect.height)}
      </span>
    </div>
  );
}
