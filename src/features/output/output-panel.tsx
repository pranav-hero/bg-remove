"use client";

import { useCallback, useEffect, useState } from "react";
import { FolderOpen, Palette } from "lucide-react";
import type { JobProgressInfo, JobRecord } from "@shared/job";
import type { OutputFormat } from "@shared/output-naming";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { humanError } from "@/lib/errors";
import { request, useIpcEvent } from "@/lib/ipc";
import { saveClipObjectsNow, useObjectsStore } from "@/lib/objects-store";
import { useRefineStore } from "@/lib/refine-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { toast } from "sonner";
import { BACKDROP_PRESETS, SOLID_FORMATS, TRANSPARENT_FORMATS, backdropSwatchStyle } from "./export-options";

export function OutputPanel() {
  const clip = useAppStore(selectSelectedClip);
  const viewer = useAppStore((state) => state.viewer);
  const objects = useObjectsStore((state) => state.objects);
  const trackingBusy = useObjectsStore((state) => state.trackingBusy);
  const refineEntry = useRefineStore((state) => state.getForClip(clip?.id ?? null));
  const setBackground = useRefineStore((state) => state.setBackground);
  const setSettings = useAppStore((state) => state.setSettings);

  const background = refineEntry.background;
  const [transparentFormat, setTransparentFormat] = useState<OutputFormat>("prores4444");
  const [solidFormat, setSolidFormat] = useState<OutputFormat>("h264");
  const [includeAudio, setIncludeAudio] = useState(true);
  const [customHex, setCustomHex] = useState("#0ea5e9");
  const formatOptions = background.kind === "transparent" ? TRANSPARENT_FORMATS : SOLID_FORMATS;
  const format = background.kind === "transparent" ? transparentFormat : solidFormat;
  const selectedFormatInfo = formatOptions.find((item) => item.id === format) ?? formatOptions[0]!;

  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobState, setJobState] = useState<string | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const [live, setLive] = useState<JobProgressInfo | null>(null);
  const [lastOutput, setLastOutput] = useState<{ clipId: string; path: string; bytes: number } | null>(null);

  const refreshStatus = useCallback(() => {
    const clipId = useAppStore.getState().selectedId;
    if (!clipId) return;
    void Promise.all([request("jobs:list", {}), request("outputs:list", { jobId: null })])
      .then(([jobsRes, outputsRes]) => {
        if (useAppStore.getState().selectedId !== clipId) return;
        const jobs = (jobsRes.jobs as JobRecord[]).filter((job) => job.clipId === clipId);
        const job = jobs.find((item) => item.state === "running" || item.state === "queued") ?? jobs[0] ?? null;
        setJobId(job?.id ?? null);
        setJobState(job?.state ?? null);
        setJobError(job?.error ?? null);
        const outputs = (outputsRes.outputs as Array<{ jobId: string; path: string; bytes: number; created: string }>)
          .filter((output) => jobs.some((item) => item.id === output.jobId))
          .sort((a, b) => b.created.localeCompare(a.created));
        const latest = outputs[0];
        setLastOutput(latest ? { clipId, path: latest.path, bytes: latest.bytes } : null);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [clip?.id, refreshStatus]);

  useIpcEvent("jobs:changed", refreshStatus);
  useIpcEvent("outputs:changed", refreshStatus);
  useIpcEvent("jobs:progress", (payload) => {
    setLive((current) => (payload.jobId === jobId ? payload : current));
  });

  const promptedObjects = objects.filter((object) => object.clipId === clip?.id && object.visible && object.prompts.length > 0);
  const hasAudio = (clip?.probe?.audio.length ?? 0) > 0;
  const running = jobState === "queued" || jobState === "running" || jobState === "paused";
  const jobPercent = live && live.jobId === jobId ? Math.round(live.percent * 100) : null;
  const presetMatch = BACKDROP_PRESETS.some(
    (item) =>
      background.kind === item.value.kind &&
      (item.value.kind === "transparent" || (background.kind === "solid" && background.hex === item.value.hex)),
  );
  const isCustomColor = background.kind === "solid" && !presetMatch;

  const validationError = !clip
    ? "Import a video first."
    : clip.missing
      ? "Source video file is missing."
      : clip.proxyState !== "ready"
        ? "Waiting for the video preview to finish."
        : promptedObjects.length === 0
          ? "Select the subject in step 1 first."
          : trackingBusy
            ? "Wait for tracking to finish."
            : null;

  const exportVideo = async () => {
    if (!clip || validationError) return;
    setBusy(true);
    setJobError(null);
    try {
      const stem = clip.name.replace(/\.[^.]+$/, "");
      const chosen = await request("files:chooseSavePath", { defaultName: `${stem}_cutout`, format });
      if (!chosen.path) return;
      const sep = Math.max(chosen.path.lastIndexOf("/"), chosen.path.lastIndexOf("\\"));
      const chosenDir = sep > 0 ? chosen.path.slice(0, sep) : undefined;
      const audioEnabled = hasAudio && includeAudio && format !== "png16";
      const updated = await request("settings:update", {
        ...(chosenDir ? { outputDir: chosenDir } : {}),
        exportOptions: { format, scope: "combined", bitDepth: "auto", includeAudio: audioEnabled, template: "{clip}_cutout" },
      });
      setSettings(updated);
      await saveClipObjectsNow(clip.id, useObjectsStore.getState().objects);
      const { job } = (await request("jobs:enqueue", {
        type: "process",
        clipId: clip.id,
        priority: 5,
        params: {
          clipId: clip.id,
          objectIds: promptedObjects.map((object) => object.id),
          format,
          scope: "combined",
          bitDepth: "auto",
          includeAudio: audioEnabled,
          outputName: `${stem}_cutout`,
          outputPath: chosen.path,
          template: "{clip}_cutout",
          startFrame: 0,
          endFrame: Math.max(0, viewer.frameCount - 1),
          refine: refineEntry.refine,
          background,
        },
      })) as { job: JobRecord };
      setJobId(job.id);
      setJobState(job.state);
      setLive(null);
      toast.success("Export started");
    } catch (error) {
      toast.error(humanError(error));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    if (!jobId) return;
    void request("jobs:control", { id: jobId, action: "cancel" }).catch((error: unknown) => toast.error(humanError(error)));
  };

  const output = clip && lastOutput?.clipId === clip.id ? lastOutput : null;

  return (
    <div className="flex flex-col gap-3 p-3">
      <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">3. Export</span>

      <div className="flex flex-col gap-1.5">
        <span className="text-muted-foreground text-[11px]">Background</span>
        <div className="grid grid-cols-5 gap-1">
          {BACKDROP_PRESETS.map((item) => {
            const selected =
              background.kind === item.value.kind &&
              (item.value.kind === "transparent" || (background.kind === "solid" && background.hex === item.value.hex));
            return (
              <button
                key={item.label}
                type="button"
                title={item.label}
                disabled={!clip}
                onClick={() => clip && setBackground(clip.id, item.value)}
                className={cn(
                  "flex h-8 items-center justify-center rounded border transition-colors",
                  selected ? "border-primary ring-primary/30 ring-1" : "border-border hover:border-foreground/40",
                )}
              >
                <span className="border-border size-4 rounded-sm border" style={backdropSwatchStyle(item.value)} />
              </button>
            );
          })}
          <label
            title="Custom background color"
            className={cn(
              "relative flex h-8 cursor-pointer items-center justify-center rounded border transition-colors",
              isCustomColor ? "border-primary ring-primary/30 ring-1" : "border-border hover:border-foreground/40",
            )}
          >
            <span
              className="border-border flex size-4 items-center justify-center rounded-sm border"
              style={{ backgroundColor: isCustomColor && background.kind === "solid" ? background.hex : customHex }}
            >
              <Palette className="size-2.5 text-white drop-shadow" />
            </span>
            <input
              type="color"
              disabled={!clip}
              value={isCustomColor && background.kind === "solid" ? background.hex : customHex}
              onChange={(event) => {
                const hex = event.target.value;
                setCustomHex(hex);
                if (clip) setBackground(clip.id, { kind: "solid", hex });
              }}
              className="sr-only"
            />
          </label>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-muted-foreground text-[11px]">Format</span>
        <div className={cn("bg-muted/50 grid gap-0.5 rounded-md border p-0.5", formatOptions.length === 3 ? "grid-cols-3" : "grid-cols-2")}>
          {formatOptions.map((item) => {
            const active = format === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={!clip}
                onClick={() => {
                  if (background.kind === "transparent") setTransparentFormat(item.id);
                  else setSolidFormat(item.id);
                }}
                className={cn(
                  "h-7 truncate rounded-[5px] px-1 text-[10px] font-medium transition-colors disabled:opacity-45",
                  active ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <p className="text-muted-foreground text-[10px] leading-snug">{selectedFormatInfo.note}</p>
      </div>

      {hasAudio && format !== "png16" ? (
        <label className="flex cursor-pointer items-center justify-between gap-2 text-[11px]">
          <span className="text-muted-foreground">Include original audio</span>
          <input
            type="checkbox"
            disabled={!clip}
            checked={includeAudio}
            onChange={(event) => setIncludeAudio(event.target.checked)}
            className="accent-primary size-3.5 cursor-pointer rounded"
          />
        </label>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <Button size="sm" className="flex-1" disabled={Boolean(validationError) || busy || running} onClick={() => void exportVideo()}>
            {running ? "Exporting…" : "Export video"}
          </Button>
          {running ? (
            <Button size="sm" variant="outline" onClick={cancel}>
              Cancel
            </Button>
          ) : null}
        </div>
        {validationError ? <p className="text-muted-foreground text-[10px] leading-snug">{validationError}</p> : null}
        {running ? (
          <div className="flex flex-col gap-1">
            {jobPercent !== null ? <Progress value={jobPercent} className="h-1.5" /> : null}
            <span className="text-muted-foreground text-[10px] tabular-nums">
              {live && live.jobId === jobId
                ? `${live.stage === "track" ? "Tracking subject" : "Rendering"} · ${jobPercent ?? 0}%${live.etaSec > 0 ? ` · ${Math.ceil(live.etaSec)}s left` : ""}`
                : "Preparing…"}
            </span>
          </div>
        ) : null}
        {jobState === "failed" && jobError ? <p className="text-destructive text-[10px] leading-snug">{jobError}</p> : null}
        {output && !running ? (
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              className="min-w-0 flex-1 justify-between"
              onClick={() => void request("outputs:open", { path: output.path }).catch((error: unknown) => toast.error(humanError(error)))}
            >
              <span className="truncate">Open export</span>
              <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">
                {Math.max(1, Math.round(output.bytes / 1048576))} MB
              </span>
            </Button>
            <Button
              size="icon-sm"
              variant="outline"
              title="Show in folder"
              aria-label="Show exported file in folder"
              onClick={() => void request("outputs:reveal", { path: output.path }).catch((error: unknown) => toast.error(humanError(error)))}
            >
              <FolderOpen className="size-3.5" />
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
