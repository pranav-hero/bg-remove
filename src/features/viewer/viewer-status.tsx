"use client";

import type { ClipSummary } from "@shared/clip-dto";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/ipc";
import { useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";

const toolHints: Record<string, string> = {
  select: "Click to select · Alt or Right-click to exclude",
  box: "Drag a box around the subject",
  "brush-add": "Drag to add pixels to mask",
  "brush-erase": "Drag to erase pixels from mask",
  hand: "Drag to pan view · Scroll to zoom",
};

export function ViewerEmptyState({ clip, buildingPercent }: { clip: ClipSummary | null; buildingPercent: number | null }) {
  return (
    <div className="text-muted-foreground flex max-w-sm flex-col items-center gap-2 p-6 text-center text-xs">
      <p className="text-sm font-medium">
        {clip ? (buildingPercent !== null ? `Preparing preview… ${buildingPercent}%` : "Preparing preview…") : "Import a clip to begin"}
      </p>
      {!clip ? <p className="opacity-75">Select a video file, click your subject, refine edges, and export.</p> : null}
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

export function ViewerStatus({ zoom }: { zoom: number; displayRect?: { width: number; height: number } }) {
  const frame = useAppStore((state) => state.viewer.frame);
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  const tool = useObjectsStore((state) => state.tool);
  return (
    <div className="text-muted-foreground flex items-center justify-between px-3 py-1 text-[10px] tabular-nums">
      <span>
        {Math.round(zoom * 100)}% · Frame {frame + 1}/{Math.max(1, frameCount)}
      </span>
      <span className="truncate">{toolHints[tool] ?? ""}</span>
    </div>
  );
}
