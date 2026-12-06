"use client";

import { Maximize, ZoomIn } from "lucide-react";
import type { ClipSummary } from "@shared/clip-dto";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DisplayMode } from "@/lib/store";

export const DISPLAY_MODES: Array<{ value: DisplayMode; label: string }> = [
  { value: "source", label: "Source" },
  { value: "mask", label: "Mask" },
  { value: "matte", label: "Matte" },
  { value: "cutout", label: "Cutout" },
  { value: "composite", label: "Composite" },
];

export function ViewerHeader({
  clip,
  mode,
  zoom,
  onMode,
  onZoomIn,
  onFit,
}: {
  clip: ClipSummary | null;
  mode: DisplayMode;
  zoom: number;
  onMode: (mode: DisplayMode) => void;
  onZoomIn: () => void;
  onFit: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
      <div className="text-muted-foreground flex items-center gap-1 text-[11px]">
        {clip?.probe ? (
          <span className="tabular-nums">
            {clip.probe.width}×{clip.probe.height} · {clip.probe.pixFmt} · {clip.probe.bitDepth}-bit
            {clip.probe.hdr ? " · HDR" : ""}
          </span>
        ) : (
          <span>No clip selected</span>
        )}
      </div>
      <div className="flex items-center gap-1">
        {DISPLAY_MODES.map((item) => (
          <button
            key={item.value}
            type="button"
            onClick={() => onMode(item.value)}
            className={cn(
              "px-1.5 py-0.5 text-[11px] transition-colors",
              mode === item.value ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60",
            )}
          >
            {item.label}
          </button>
        ))}
        <Button variant="ghost" size="icon-xs" onClick={onZoomIn} title={`Zoom in (${Math.round(zoom * 100)}%)`}>
          <ZoomIn />
        </Button>
        <Button variant="ghost" size="icon-xs" onClick={onFit} title="Fit">
          <Maximize />
        </Button>
      </div>
    </div>
  );
}
