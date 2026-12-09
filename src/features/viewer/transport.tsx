"use client";

import { useMemo } from "react";
import { ChevronsLeft, ChevronsRight, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";
import { formatTimecode } from "./format";

export function Transport() {
  const clip = useAppStore(selectSelectedClip);
  const viewer = useAppStore((state) => state.viewer);
  const updateViewer = useAppStore((state) => state.updateViewer);
  const setFrame = useAppStore((state) => state.setFrame);
  const activeObjectId = useObjectsStore((state) => state.activeObjectId);
  const objects = useObjectsStore((state) => state.objects);
  const coverageByObject = useObjectsStore((state) => state.coverageByObject);
  const fps = clip?.probe?.fps;
  const startTime = clip?.probe?.startTimeSec ?? 0;

  const step = (delta: number) => {
    setFrame(Math.max(0, Math.min(viewer.frameCount - 1, viewer.frame + delta)));
  };

  const activeObj = objects.find((o) => o.id === activeObjectId) ?? objects[0];
  const coverageSegments = useMemo(() => {
    if (!activeObj || viewer.frameCount <= 0) return [];
    const map = coverageByObject[activeObj.id] ?? {};
    const segments: Array<{ start: number; end: number; color: string }> = [];
    let current: { start: number; end: number; color: string } | null = null;
    for (let f = 0; f < viewer.frameCount; f += 1) {
      const state = map[f];
      if (!state) {
        if (current) {
          segments.push(current);
          current = null;
        }
        continue;
      }
      const color = state === "prompted" || state === "edited" ? "#22c55e" : "#38bdf8";
      if (current && current.color === color && current.end === f - 1) {
        current.end = f;
      } else {
        if (current) segments.push(current);
        current = { start: f, end: f, color };
      }
    }
    if (current) segments.push(current);
    return segments;
  }, [activeObj, coverageByObject, viewer.frameCount]);

  const timecode = fps ? formatTimecode(startTime + viewer.frame / (fps.num / fps.den), fps) : "00:00:00:00";
  const duration = fps ? formatTimecode(startTime + viewer.frameCount / (fps.num / fps.den), fps) : "00:00:00:00";
  const disabled = !clip || viewer.frameCount === 0;
  const maxFrame = Math.max(1, viewer.frameCount - 1);

  return (
    <div className="border-t px-3 py-2">
      <div className="flex items-center gap-1.5">
        <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => setFrame(0)} title="First frame (Home)">
          <SkipBack />
        </Button>
        <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => step(-10)} title="Back 10 frames">
          <ChevronsLeft />
        </Button>
        <Button
          size="icon-sm"
          variant={viewer.playing ? "secondary" : "default"}
          disabled={disabled}
          onClick={() => {
            if (!viewer.playing && viewer.frame >= maxFrame) setFrame(0);
            updateViewer({ playing: !viewer.playing });
          }}
          title="Play / Pause (Space)"
        >
          {viewer.playing ? <Pause /> : <Play />}
        </Button>
        <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => step(10)} title="Forward 10 frames">
          <ChevronsRight />
        </Button>
        <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => setFrame(maxFrame)} title="Last frame (End)">
          <SkipForward />
        </Button>
        <div className="ml-2 font-mono text-[11px] tabular-nums">
          <span className="text-foreground">{timecode}</span>
          <span className="text-muted-foreground"> / {duration}</span>
        </div>
      </div>
      <div className="relative mt-2 flex flex-col gap-1">
        {viewer.frameCount > 1 ? (
          <div className="bg-muted/60 relative h-1 w-full overflow-hidden rounded-full">
            {coverageSegments.map((seg) => (
              <div
                key={`${seg.start}-${seg.end}-${seg.color}`}
                className="absolute inset-y-0 opacity-85"
                style={{
                  left: `${(seg.start / maxFrame) * 100}%`,
                  width: `${Math.max(0.6, ((seg.end - seg.start + 1) / Math.max(1, viewer.frameCount)) * 100)}%`,
                  backgroundColor: seg.color,
                }}
              />
            ))}
          </div>
        ) : null}
        <Slider
          value={[viewer.frame]}
          min={0}
          max={maxFrame}
          step={1}
          disabled={disabled}
          onValueChange={(value) => {
            const next = Array.isArray(value) ? (value[0] ?? 0) : value;
            if (viewer.playing) updateViewer({ playing: false });
            setFrame(next);
          }}
        />
      </div>
    </div>
  );
}
