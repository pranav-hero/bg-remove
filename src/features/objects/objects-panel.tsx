"use client";

import { Eraser, Loader2, MousePointerClick, Paintbrush, Play, RotateCcw, Sparkles, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";
import type { SelectionTool } from "@/lib/objects-store";
import { runAutoDetectOnCurrentFrame } from "./auto-detect-client";

const TOOLS: Array<{ id: SelectionTool; label: string; title: string; icon: typeof MousePointerClick }> = [
  { id: "select", label: "Smart", title: "Click or drag box to select, right-click removes (V)", icon: MousePointerClick },
  { id: "brush-add", label: "Add", title: "Paint brush to include area (B)", icon: Paintbrush },
  { id: "brush-erase", label: "Erase", title: "Paint brush to erase area (E)", icon: Eraser },
];

export function ObjectsPanel() {
  const clip = useAppStore(selectSelectedClip);
  const frame = useAppStore((state) => state.viewer.frame);
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  const updateViewer = useAppStore((state) => state.updateViewer);
  const objects = useObjectsStore((state) => state.objects);
  const activeId = useObjectsStore((state) => state.activeObjectId);
  const toolMode = useObjectsStore((state) => state.toolMode);
  const brushSize = useObjectsStore((state) => state.brushSize);
  const coverageByObject = useObjectsStore((state) => state.coverageByObject);
  const decodingBusy = useObjectsStore((state) => state.decodingBusy);
  const autoDetectBusy = useObjectsStore((state) => state.autoDetectBusy);
  const trackingBusy = useObjectsStore((state) => state.trackingBusy);
  const trackingProgress = useObjectsStore((state) => state.trackingProgress);
  const setToolMode = useObjectsStore((state) => state.setToolMode);
  const setBrushSize = useObjectsStore((state) => state.setBrushSize);
  const resetObjectSelection = useObjectsStore((state) => state.resetObjectSelection);
  const undoLastPrompt = useObjectsStore((state) => state.undoLastPrompt);
  const trackActiveObject = useObjectsStore((state) => state.trackActiveObject);
  const cancelTracking = useObjectsStore((state) => state.cancelTracking);

  const activeObject =
    objects.find((object) => object.id === activeId && object.clipId === clip?.id) ??
    objects.find((object) => object.clipId === clip?.id) ??
    null;
  const hasPrompts = Boolean(activeObject && activeObject.prompts.length > 0);
  const ready = Boolean(clip?.probe && clip.proxyState === "ready");
  const lastFrame = Math.max(0, frameCount - 1);
  const coverageMap = activeObject ? (coverageByObject[activeObject.id] ?? {}) : {};
  const trackedFrames = Object.entries(coverageMap).filter(
    ([key, value]) => Number(key) >= 0 && Number(key) <= lastFrame && value !== "stale",
  ).length;
  const totalFrames = Math.max(1, frameCount);
  const busy = decodingBusy || autoDetectBusy;
  const trackPct = trackingProgress ? Math.min(100, Math.round((trackingProgress.completed / trackingProgress.total) * 100)) : 0;

  return (
    <div className="flex flex-col gap-2.5 border-b p-3">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">1. Select Subject</span>
        {hasPrompts ? (
          <span className="text-muted-foreground font-mono text-[10px] tabular-nums">
            {trackedFrames}/{totalFrames} frames
          </span>
        ) : null}
      </div>

      <div className="bg-muted/50 grid grid-cols-3 gap-0.5 rounded-md border p-0.5">
        {TOOLS.map((tool) => {
          const Icon = tool.icon;
          const active = toolMode === tool.id;
          return (
            <button
              key={tool.id}
              type="button"
              title={tool.title}
              disabled={!ready}
              onClick={() => setToolMode(tool.id)}
              className={cn(
                "flex h-7 items-center justify-center gap-1 rounded-[5px] text-[11px] font-medium transition-colors disabled:opacity-45",
                active ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3" />
              <span>{tool.label}</span>
            </button>
          );
        })}
      </div>

      {toolMode !== "select" ? (
        <div className="flex flex-col gap-1.5 rounded-md border px-2.5 py-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-muted-foreground">Brush size</span>
            <span className="font-mono text-[10px] tabular-nums">{brushSize}px</span>
          </div>
          <Slider
            value={[brushSize]}
            min={6}
            max={100}
            step={2}
            disabled={!ready}
            onValueChange={(value) => setBrushSize(Array.isArray(value) ? (value[0] ?? 28) : value)}
          />
        </div>
      ) : null}

      <p className="text-muted-foreground text-[10px] leading-snug">
        {!ready
          ? "Waiting for the video preview to load."
          : toolMode === "select"
            ? "Click or drag a box to select. Right-click removes unwanted areas."
            : "Drag to paint mask edges. Right-click switches to erase."}
      </p>

      <div className="flex items-center gap-1.5">
        <Button size="sm" variant="secondary" className="flex-1" disabled={!ready || busy || trackingBusy} onClick={() => void runAutoDetectOnCurrentFrame()}>
          {busy ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Sparkles data-icon="inline-start" />}
          {decodingBusy ? "Selecting…" : autoDetectBusy ? "Detecting…" : "Auto select"}
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          title="Undo last edit (Ctrl+Z)"
          aria-label="Undo last edit"
          disabled={!clip || !hasPrompts || busy || trackingBusy}
          onClick={() => clip && void undoLastPrompt(clip, frame)}
        >
          <Undo2 className="size-3.5" />
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          title="Reset selection"
          aria-label="Reset selection"
          disabled={!clip || !activeObject || !hasPrompts || trackingBusy}
          onClick={() => {
            if (!clip || !activeObject) return;
            resetObjectSelection(clip.id, activeObject.id);
            updateViewer({ mode: "source" });
          }}
        >
          <RotateCcw className="size-3.5" />
        </Button>
      </div>

      {hasPrompts && totalFrames > 1 ? (
        trackingBusy && clip && activeObject ? (
          <div className="bg-muted/30 flex flex-col gap-1.5 rounded-lg border p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium tabular-nums">
                Tracking… {trackPct}%
                {trackingProgress && trackingProgress.fps > 0 ? ` (${trackingProgress.fps.toFixed(1)} fps)` : ""}
              </span>
              <Button size="xs" variant="ghost" onClick={() => void cancelTracking(clip.id, activeObject.id)}>
                Cancel
              </Button>
            </div>
            <Progress value={trackPct} className="h-1.5" />
          </div>
        ) : (
          <Button
            size="sm"
            variant={trackedFrames >= totalFrames ? "outline" : "default"}
            disabled={!ready || busy || trackingBusy}
            onClick={() => clip && void trackActiveObject(clip, frame, "both")}
          >
            <Play data-icon="inline-start" />
            {trackedFrames >= totalFrames ? "Re-track video" : "Track full video"}
          </Button>
        )
      ) : null}
    </div>
  );
}
