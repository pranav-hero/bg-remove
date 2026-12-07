"use client";

import { useState } from "react";
import { Eye, EyeOff, Loader2, Play, Plus, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { engineCall } from "@/lib/engine-port";
import { humanError } from "@/lib/errors";
import { request } from "@/lib/ipc";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { extractFramePrompts, useObjectsStore } from "@/lib/objects-store";
import { toast } from "sonner";

function promptLabel(kind: string, label: number): string {
  if (kind === "point") return label === 0 ? "-pt" : "+pt";
  if (kind === "brush") return label === 0 ? "-brush" : "+brush";
  return kind;
}

export function ObjectsPanel() {
  const clip = useAppStore(selectSelectedClip);
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  const inPoint = useAppStore((state) => state.viewer.inPoint);
  const outPoint = useAppStore((state) => state.viewer.outPoint);
  const setFrame = useAppStore((state) => state.setFrame);
  const objects = useObjectsStore((state) => state.objects);
  const activeId = useObjectsStore((state) => state.activeObjectId);
  const tracking = useObjectsStore((state) => state.tracking);
  const coverageByObject = useObjectsStore((state) => state.coverageByObject);
  const addObject = useObjectsStore((state) => state.addObject);
  const selectObject = useObjectsStore((state) => state.selectObject);
  const updateObject = useObjectsStore((state) => state.updateObject);
  const removeObject = useObjectsStore((state) => state.removeObject);
  const removePrompt = useObjectsStore((state) => state.removePrompt);
  const setTracking = useObjectsStore((state) => state.setTracking);
  const refreshCoverage = useObjectsStore((state) => state.refreshCoverage);
  const bumpMaskVersion = useObjectsStore((state) => state.bumpMaskVersion);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [trackBusy, setTrackBusy] = useState(false);

  const activeObject = objects.find((object) => object.id === activeId) ?? null;

  const onDeletePrompt = async (seq: number) => {
    if (!activeObject || !clip?.probe) return;
    const result = removePrompt(activeObject.id, seq);
    if (!result) return;
    const lastFrame = Math.max(0, frameCount - 1);
    const updated = useObjectsStore.getState().objects.find((o) => o.id === activeObject.id);
    if (result.remainingOnFrame > 0 && updated) {
      const remaining = extractFramePrompts(updated, result.removedFrame);
      if (remaining.points.length > 0 || remaining.box) {
        try {
          const decoded = await engineCall<{ candidates: never[]; bestIndex: number }>("seg:decode", {
            clipId: clip.id,
            objectId: activeObject.id,
            frame: result.removedFrame,
            points: remaining.points,
            box: remaining.box,
            strokes: remaining.strokes,
            sourceWidth: clip.probe.width,
            sourceHeight: clip.probe.height,
          });
          const curr = useObjectsStore.getState();
          curr.updateObject(
            activeObject.id,
            {
              candidatesByFrame: {
                ...updated.candidatesByFrame,
                [result.removedFrame]: { candidates: decoded.candidates, candidateIndex: decoded.bestIndex },
              },
            },
            false,
          );
          bumpMaskVersion();
          return;
        } catch {
          void 0;
        }
      }
    }
    const invalidateFrom = result.remainingOnFrame === 0 ? result.removedFrame : result.removedFrame + 1;
    if (invalidateFrom <= lastFrame) {
      await engineCall("masks:invalidate", {
        clipId: activeObject.clipId,
        objectId: activeObject.id,
        fromFrame: invalidateFrom,
        toFrame: lastFrame,
      }).catch(() => undefined);
    }
    bumpMaskVersion();
    void refreshCoverage(clip.id, [activeObject.id]);
  };

  const trackActiveRange = async () => {
    if (!clip || !activeObject || activeObject.prompts.length === 0) return;
    const minFrame = Math.min(inPoint, outPoint);
    const maxFrame = Math.max(inPoint, outPoint);
    const anchors = activeObject.prompts.map((p) => p.frame).sort((a, b) => a - b);
    const anchorFrame = anchors.find((f) => f >= minFrame && f <= maxFrame) ?? anchors[0]!;
    const total = Math.max(1, maxFrame - minFrame + 1);
    setTrackBusy(true);
    setTracking({ objectId: activeObject.id, completed: 0, total, etaMs: 0, fps: 0 });
    try {
      const res = await request("track:run", {
        clipId: clip.id,
        objectId: activeObject.id,
        direction: "both",
        anchorFrame,
        minFrame,
        maxFrame,
      });
      await refreshCoverage(clip.id, [activeObject.id]);
      bumpMaskVersion();
      toast.success(`Tracked ${res.frames} frames for ${activeObject.name}`);
    } catch (error) {
      toast.error(humanError(error));
    } finally {
      setTrackBusy(false);
      setTracking(null);
    }
  };

  const cancelTrack = () => {
    if (!clip || !activeObject) return;
    void request("track:cancel", { clipId: clip.id, objectId: activeObject.id }).catch((error: unknown) =>
      toast.error(humanError(error)),
    );
  };

  const rangeTotal = Math.max(1, outPoint - inPoint + 1);
  const rangeCovered = activeObject
    ? Object.keys(coverageByObject[activeObject.id] ?? {}).filter((key) => {
        const f = Number(key);
        return f >= inPoint && f <= outPoint;
      }).length
    : 0;
  const activeTracking = Boolean(tracking && activeObject && tracking.objectId === activeObject.id) || trackBusy;
  const trackPercent = tracking ? Math.round((tracking.completed / Math.max(1, tracking.total)) * 100) : 0;

  return (
    <div className="flex flex-col gap-2 p-2.5">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">Subject</span>
        <Button size="xs" variant="outline" disabled={!clip} onClick={() => clip && addObject(clip.id, frameCount)}>
          <Plus className="size-3" />
          Add
        </Button>
      </div>
      {objects.length === 0 ? (
        <p className="text-muted-foreground text-[11px] leading-relaxed">
          {clip ? "Click your subject in the viewer. Alt-click or Right-click excludes an area." : "Select a clip first."}
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          {objects.map((obj) => {
            const active = obj.id === activeId;
            return (
              <div
                key={obj.id}
                onClick={() => selectObject(obj.id)}
                className={cn(
                  "flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
                  active ? "bg-accent border-border" : "border-transparent hover:bg-accent/50",
                )}
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: obj.color }} />
                {editingId === obj.id ? (
                  <input
                    autoFocus
                    className="bg-background min-w-0 flex-1 rounded border px-1 py-0.5 text-xs outline-none"
                    value={draftName}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => setDraftName(event.target.value)}
                    onBlur={() => {
                      const trimmed = draftName.trim();
                      if (trimmed) updateObject(obj.id, { name: trimmed });
                      setEditingId(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        const trimmed = draftName.trim();
                        if (trimmed) updateObject(obj.id, { name: trimmed });
                        setEditingId(null);
                      } else if (event.key === "Escape") {
                        setEditingId(null);
                      }
                    }}
                  />
                ) : (
                  <span
                    className="min-w-0 flex-1 truncate font-medium"
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      setEditingId(obj.id);
                      setDraftName(obj.name);
                    }}
                    title="Double-click to rename"
                  >
                    {obj.name}
                  </span>
                )}
                <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">
                  {obj.prompts.length} prompts
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={obj.visible ? "Hide subject" : "Show subject"}
                  onClick={(event) => {
                    event.stopPropagation();
                    updateObject(obj.id, { visible: !obj.visible });
                  }}
                >
                  {obj.visible ? <Eye className="size-3" /> : <EyeOff className="size-3 opacity-50" />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Delete subject"
                  onClick={(event) => {
                    event.stopPropagation();
                    removeObject(obj.id);
                  }}
                >
                  <Trash2 className="size-3" />
                </Button>
              </div>
            );
          })}
        </div>
      )}
      {activeObject && activeObject.prompts.length > 0 ? (
        <>
          <div className="flex flex-wrap gap-1 border-t pt-2">
            {activeObject.prompts.map((prompt) => (
              <span
                key={prompt.seq}
                className="bg-muted inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
              >
                <button type="button" onClick={() => setFrame(prompt.frame)} className="hover:underline tabular-nums">
                  f{prompt.frame} {promptLabel(prompt.kind, prompt.label)}
                </button>
                <button
                  type="button"
                  aria-label="Delete prompt"
                  onClick={() => void onDeletePrompt(prompt.seq)}
                  className="text-muted-foreground hover:text-destructive"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <div className="flex flex-col gap-1.5 border-t pt-2">
            <div className="flex items-center justify-between text-[10px] tabular-nums">
              <span className="text-muted-foreground">Mask coverage (IN–OUT)</span>
              <span className="text-foreground font-medium">
                {rangeCovered}/{rangeTotal} frames
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="secondary"
                className="flex-1"
                disabled={!clip || clip.proxyState !== "ready" || activeTracking}
                onClick={() => void trackActiveRange()}
              >
                {activeTracking ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
                {activeTracking ? "Tracking…" : "Track IN–OUT"}
              </Button>
              {activeTracking ? (
                <Button size="xs" variant="outline" onClick={cancelTrack} title="Stop tracking">
                  <Square className="size-2.5" />
                </Button>
              ) : null}
            </div>
            {activeTracking && tracking ? (
              <div className="flex flex-col gap-1">
                <Progress value={trackPercent} className="h-1" />
                <span className="text-muted-foreground text-[10px] tabular-nums">
                  {tracking.completed}/{tracking.total} ({trackPercent}%)
                  {tracking.fps > 0 ? ` · ${tracking.fps.toFixed(1)} fps` : ""}
                </span>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
