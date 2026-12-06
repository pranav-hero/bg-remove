"use client";

import { useState } from "react";
import { ArrowLeft, ArrowLeftRight, ArrowRight, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { request, useIpcEvent } from "@/lib/ipc";
import { useObjectsStore } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { humanError } from "@/lib/errors";
import { toast } from "sonner";

export function TrackControls({ onCoverageRefresh }: { onCoverageRefresh: () => void }) {
  const clip = useAppStore(selectSelectedClip);
  const viewer = useAppStore((state) => state.viewer);
  const activeId = useObjectsStore((state) => state.activeObjectId);
  const objects = useObjectsStore((state) => state.objects);
  const bumpMaskVersion = useObjectsStore((state) => state.bumpMaskVersion);
  const activeObj = objects.find((o) => o.id === activeId) ?? null;

  const [tracking, setTracking] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [lastDirection, setLastDirection] = useState<"forward" | "backward" | "both">("forward");
  const [progress, setProgress] = useState<{ fps: number; etaSec: number; completed: number; total: number } | null>(null);

  useIpcEvent("engine:event", (payload) => {
    if (payload.method !== "progress") return;
    const params = payload.params as { id?: string; fps?: number; etaSec?: number; completed?: number; total?: number };
    if (params.id === activeId && typeof params.completed === "number") {
      setProgress({
        fps: params.fps ?? 0,
        etaSec: params.etaSec ?? 0,
        completed: params.completed,
        total: params.total ?? 1,
      });
    }
  });

  useIpcEvent("engine:status", (payload) => {
    if (tracking && payload.status === "failed") {
      setInterrupted(true);
      setTracking(false);
    }
  });

  const startTrack = async (direction: "forward" | "backward" | "both") => {
    if (!clip || !activeObj || activeObj.prompts.length === 0) return;
    setLastDirection(direction);
    setInterrupted(false);
    setTracking(true);
    setProgress(null);
    try {
      await request("track:run", {
        clipId: clip.id,
        objectId: activeObj.id,
        direction,
        anchorFrame: viewer.frame,
        minFrame: viewer.inPoint,
        maxFrame: viewer.outPoint,
      });
      bumpMaskVersion();
      onCoverageRefresh();
    } catch (error) {
      toast.error(humanError(error));
    } finally {
      setTracking(false);
    }
  };

  const cancelTrack = () => {
    if (!clip || !activeObj) return;
    void request("track:cancel", { clipId: clip.id, objectId: activeObj.id }).catch(() => undefined);
  };

  const disabled = !clip || clip.proxyState !== "ready" || !activeObj || activeObj.prompts.length === 0 || tracking;
  const reason = !clip
    ? "Select a clip first"
    : clip.proxyState !== "ready"
      ? "Wait for proxy"
      : !activeObj || activeObj.prompts.length === 0
        ? "Select an object with a prompt first"
        : "";

  return (
    <div className="flex items-center gap-1.5 text-[11px]">
      <Tooltip>
        <TooltipTrigger asChild>
          <span>
            <Button variant="ghost" size="icon-xs" disabled={disabled} aria-label="Track backward" onClick={() => void startTrack("backward")}>
              <ArrowLeft className="size-3.5" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{disabled ? reason : "Track backward"}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <span>
            <Button variant="ghost" size="icon-xs" disabled={disabled} aria-label="Track both" onClick={() => void startTrack("both")}>
              <ArrowLeftRight className="size-3.5" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{disabled ? reason : "Track backward and forward"}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <span>
            <Button variant="ghost" size="icon-xs" disabled={disabled} aria-label="Track forward" onClick={() => void startTrack("forward")}>
              <ArrowRight className="size-3.5" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{disabled ? reason : "Track forward"}</TooltipContent>
      </Tooltip>
      {tracking ? (
        <>
          <Button variant="ghost" size="icon-xs" aria-label="Cancel tracking" onClick={cancelTrack}>
            <Square className="size-3" />
          </Button>
          {progress ? (
            <span className="text-muted-foreground tabular-nums">
              {progress.completed}/{progress.total} · {progress.fps.toFixed(1)} fps · {Math.ceil(progress.etaSec)}s
            </span>
          ) : (
            <span className="text-muted-foreground">tracking…</span>
          )}
        </>
      ) : null}
      {interrupted ? (
        <Button variant="outline" size="xs" onClick={() => void startTrack(lastDirection)}>
          <RotateCcw className="mr-1 size-3" />
          Interrupted · Resume
        </Button>
      ) : null}
    </div>
  );
}
