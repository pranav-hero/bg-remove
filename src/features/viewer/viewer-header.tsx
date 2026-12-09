"use client";

import { Maximize, ZoomIn, ZoomOut } from "lucide-react";
import type { ClipSummary } from "@shared/clip-dto";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DisplayMode } from "@/lib/store";

const DISPLAY_MODES: Array<{ value: DisplayMode; label: string }> = [
  { value: "source", label: "Original" },
  { value: "cutout", label: "Result" },
];

export function ViewerHeader({
  clip,
  mode,
  frame,
  frameCount,
  zoom,
  resultAvailable,
  onMode,
  onZoomIn,
  onZoomOut,
  onFit,
}: {
  clip: ClipSummary | null;
  mode: DisplayMode;
  frame: number;
  frameCount: number;
  zoom: number;
  resultAvailable: boolean;
  onMode: (mode: DisplayMode) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
      <div className="text-muted-foreground flex min-w-0 items-center gap-1 text-[11px]">
        {clip?.probe ? (
          <span className="truncate tabular-nums">
            {clip.probe.width}×{clip.probe.height} · {(clip.probe.fps.num / clip.probe.fps.den).toFixed(2).replace(/\.00$/, "")} fps ·{" "}
            {frame + 1}/{Math.max(1, frameCount)}
          </span>
        ) : (
          <span>No video loaded</span>
        )}
      </div>
      <div className="flex items-center gap-1">
        <Tabs value={mode} onValueChange={(value) => onMode(value as DisplayMode)}>
          <TabsList className="h-6 p-0.5">
            {DISPLAY_MODES.map((item) => (
              <TabsTrigger
                key={item.value}
                value={item.value}
                disabled={item.value === "cutout" && !resultAvailable}
                title={item.value === "cutout" && !resultAvailable ? "Select a subject first" : undefined}
                onClick={() => onMode(item.value)}
                className="h-5 px-2 py-0 text-[11px]"
              >
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="bg-border mx-1 h-4 w-px" />
        <Button variant="ghost" size="icon-xs" onClick={onZoomOut} title="Zoom out" aria-label="Zoom out">
          <ZoomOut />
        </Button>
        <span className="text-muted-foreground min-w-8 text-center text-[10px] tabular-nums">{Math.round(zoom * 100)}%</span>
        <Button variant="ghost" size="icon-xs" onClick={onZoomIn} title="Zoom in" aria-label="Zoom in">
          <ZoomIn />
        </Button>
        <Button variant="ghost" size="icon-xs" onClick={onFit} title="Fit to frame" aria-label="Fit">
          <Maximize />
        </Button>
      </div>
    </div>
  );
}
