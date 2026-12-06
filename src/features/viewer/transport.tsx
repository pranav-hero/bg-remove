"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronsLeft, ChevronsRight, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/ipc";
import { useObjectsStore } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { TrackControls } from "../timeline/track-controls";
import { TrackLanes } from "../timeline/track-lanes";
import type { CoverageItem } from "../timeline/track-lanes";
import { formatTimecode } from "./format";

export function Transport() {
  const clip = useAppStore(selectSelectedClip);
  const viewer = useAppStore((state) => state.viewer);
  const updateViewer = useAppStore((state) => state.updateViewer);
  const setFrame = useAppStore((state) => state.setFrame);
  const objects = useObjectsStore((state) => state.objects);
  const [coverageByObject, setCoverageByObject] = useState<Record<string, CoverageItem[]>>({});
  const fps = clip?.probe?.fps;
  const startTime = clip?.probe?.startTimeSec ?? 0;

  const refreshCoverage = useCallback(() => {
    if (!clip) return;
    void Promise.all(
      objects.map(async (obj) => {
        const res = await request("masks:coverage", { clipId: clip.id, objectId: obj.id }).catch(() => ({ coverage: [] }));
        return [obj.id, res.coverage] as const;
      }),
    ).then((entries) => {
      setCoverageByObject(Object.fromEntries(entries));
    });
  }, [clip, objects]);

  useEffect(() => {
    refreshCoverage();
  }, [refreshCoverage]);

  const step = (delta: number) => {
    setFrame(Math.max(0, Math.min(viewer.frameCount - 1, viewer.frame + delta)));
  };

  const timecode = fps ? formatTimecode(startTime + viewer.frame / (fps.num / fps.den), fps) : "00:00:00:00";
  const duration = fps ? formatTimecode(startTime + viewer.frameCount / (fps.num / fps.den), fps) : "00:00:00:00";
  const disabled = !clip || viewer.frameCount === 0;

  return (
    <div className="border-t px-3 py-2">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => setFrame(viewer.inPoint)} title="In point">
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
            if (!viewer.playing && viewer.frame >= viewer.outPoint) setFrame(viewer.inPoint);
            updateViewer({ playing: !viewer.playing });
          }}
          title="Play or pause"
        >
          {viewer.playing ? <Pause /> : <Play />}
        </Button>
        <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => step(10)} title="Forward 10 frames">
          <ChevronsRight />
        </Button>
        <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => setFrame(viewer.outPoint)} title="Out point">
          <SkipForward />
        </Button>
        <div className="ml-2 font-mono text-[11px] tabular-nums">
          <span className="text-foreground">{timecode}</span>
          <span className="text-muted-foreground"> / {duration}</span>
          <span className="text-muted-foreground"> · f{viewer.frame}</span>
        </div>
        <div className="ml-auto flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <TrackControls onCoverageRefresh={refreshCoverage} />
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground rounded border px-1.5 py-0.5"
            disabled={disabled}
            onClick={() => updateViewer({ inPoint: Math.min(viewer.frame, viewer.outPoint) })}
            title="Set in point (I)"
          >
            IN {viewer.inPoint}
          </button>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground rounded border px-1.5 py-0.5"
            disabled={disabled}
            onClick={() => updateViewer({ outPoint: Math.max(viewer.frame, viewer.inPoint) })}
            title="Set out point (O)"
          >
            OUT {viewer.outPoint}
          </button>
        </div>
      </div>
      <Slider
        className="mt-2"
        value={[viewer.frame]}
        min={0}
        max={Math.max(0, viewer.frameCount - 1)}
        step={1}
        disabled={disabled}
        onValueChange={(value) => {
          const next = Array.isArray(value) ? value[0] : value;
          if (typeof next === "number") setFrame(next);
          updateViewer({ playing: false });
        }}
      />
      <TrackLanes coverageByObject={coverageByObject} />
    </div>
  );
}
