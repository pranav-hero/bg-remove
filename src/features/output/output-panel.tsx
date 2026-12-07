"use client";

import { useCallback, useEffect, useState } from "react";
import type { JobProgressInfo, JobRecord } from "@shared/job";
import type { BackgroundSource } from "@shared/background";
import { BACKGROUND_PRESETS } from "@shared/background";
import { formatOutputName, resolveScopedObjectLabel } from "@shared/output-naming";
import type { ExportScope, OutputFormat } from "@shared/output-naming";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { humanError } from "@/lib/errors";
import { request, useIpcEvent } from "@/lib/ipc";
import { toStoredObjects, useObjectsStore } from "@/lib/objects-store";
import { useRefineStore } from "@/lib/refine-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { toast } from "sonner";
import { BACKGROUND_SWATCHES, EXPORT_FORMATS, fetchClipExportStatus, formatDescription } from "./output-helpers";

export function OutputPanel() {
  const clip = useAppStore(selectSelectedClip);
  const viewer = useAppStore((state) => state.viewer);
  const objects = useObjectsStore((state) => state.objects);
  const activeObjectId = useObjectsStore((state) => state.activeObjectId);
  const refineEntry = useRefineStore((state) => state.getForClip(clip?.id ?? null));
  const setBackground = useRefineStore((state) => state.setBackground);
  const settings = useAppStore((state) => state.settings);
  const setSettings = useAppStore((state) => state.setSettings);

  const [lastOutputState, setLastOutputState] = useState<{ clipId: string; path: string; bytes: number } | null>(null);
  const [formatOverride, setFormatOverride] = useState<OutputFormat | null>(null);
  const [audioOverride, setAudioOverride] = useState<boolean | null>(null);
  const settingsFormat = settings?.exportOptions.format;
  const format: OutputFormat =
    formatOverride ?? (settingsFormat && EXPORT_FORMATS.some((item) => item.value === settingsFormat) ? settingsFormat : "prores4444");
  const includeAudio = audioOverride ?? settings?.exportOptions.includeAudio ?? true;
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobClipId, setJobClipId] = useState<string | null>(null);
  const [jobState, setJobState] = useState<string | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const [live, setLive] = useState<JobProgressInfo | null>(null);

  const refreshSelectedClipStatus = useCallback(() => {
    const clipId = useAppStore.getState().selectedId;
    if (!clipId) return;
    void fetchClipExportStatus(clipId)
      .then((res) => {
        if (useAppStore.getState().selectedId !== res.clipId) return;
        setJobId(res.job?.id ?? null);
        setJobClipId(res.job ? res.clipId : null);
        setJobState(res.job?.state ?? null);
        setJobError(res.job?.error ?? null);
        setLastOutputState(res.lastOutput ? { clipId: res.clipId, ...res.lastOutput } : null);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!clip?.id) return;
    let cancelled = false;
    void fetchClipExportStatus(clip.id)
      .then((res) => {
        if (cancelled || useAppStore.getState().selectedId !== res.clipId) return;
        setJobId(res.job?.id ?? null);
        setJobClipId(res.job ? res.clipId : null);
        setJobState(res.job?.state ?? null);
        setJobError(res.job?.error ?? null);
        setLastOutputState(res.lastOutput ? { clipId: res.clipId, ...res.lastOutput } : null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [clip?.id]);

  useIpcEvent("outputs:changed", refreshSelectedClipStatus);
  useIpcEvent("jobs:changed", refreshSelectedClipStatus);
  useIpcEvent("jobs:progress", (payload) => {
    setLive((current) => (payload.jobId === jobId ? payload : current));
  });

  const activeObj = objects.find((o) => o.id === activeObjectId) ?? objects[0];
  const frameCount = Math.max(1, viewer.outPoint - viewer.inPoint + 1);
  const promptedObjects = objects.filter((object) => object.prompts.length > 0 && object.visible);
  const background = refineEntry.background;
  const videoOutput = format === "prores4444" || format === "prores4444xq" || format === "h264" || format === "prores422hq";
  const compositeOutput = format === "h264" || format === "prores422hq";
  const showBackground = compositeOutput || viewer.mode === "composite";
  const hasAudioStream = (clip?.probe?.audio.length ?? 0) > 0;

  const previewName = formatOutputName("{clip}_{object}_{format}", {
    clip: clip?.name.replace(/\.[^.]+$/, "") ?? "clip",
    object: resolveScopedObjectLabel("combined", activeObj?.name),
    format,
  });

  const validationError = !clip
    ? "Select a clip first."
    : clip.missing
      ? "Source file is missing."
      : clip.proxyState !== "ready"
        ? "Wait for preview preparation to finish."
        : promptedObjects.length === 0
          ? "Click your subject in the viewer first."
          : null;

  const enqueue = async () => {
    if (!clip || validationError) return;
    setBusy(true);
    setJobError(null);
    try {
      const scope: ExportScope = "combined";
      const bitDepth = "auto" as const;
      await request("settings:update", { exportOptions: { format, scope, bitDepth, includeAudio, template: "{clip}_{object}_{format}" } });
      await request("objects:save", { clipId: clip.id, objects: toStoredObjects(objects, clip.id) });
      const { job } = (await request("jobs:enqueue", {
        type: "process",
        clipId: clip.id,
        priority: 5,
        params: {
          clipId: clip.id,
          objectIds: promptedObjects.map((o) => o.id),
          format,
          scope,
          bitDepth,
          includeAudio: videoOutput && hasAudioStream ? includeAudio : false,
          outputName: previewName,
          template: "{clip}_{object}_{format}",
          startFrame: viewer.inPoint,
          endFrame: viewer.outPoint,
          refine: refineEntry.refine,
          background: compositeOutput ? background : { kind: "transparent" },
        },
      })) as { job: JobRecord };
      setJobId(job.id);
      setJobClipId(clip.id);
      setJobState(job.state);
      setLive(null);
      toast.success(`Export started: ${previewName}`);
    } catch (error) {
      toast.error(humanError(error));
    } finally {
      setBusy(false);
    }
  };

  const jobVisible = Boolean(clip) && jobClipId === clip?.id;
  const running = jobVisible && (jobState === "queued" || jobState === "running" || jobState === "paused");
  const jobPercent = live && live.jobId === jobId ? Math.round(live.percent * 100) : null;
  const lastOutput = clip && lastOutputState?.clipId === clip.id ? lastOutputState : null;

  const cancel = () => {
    if (!jobId) return;
    void request("jobs:control", { id: jobId, action: "cancel" }).catch((error: unknown) => toast.error(humanError(error)));
  };

  const chooseBackground = (next: BackgroundSource) => {
    if (clip) setBackground(clip.id, next);
  };

  return (
    <div className="flex flex-col gap-2.5 p-2.5">
      <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">Export</span>
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-[11px]">Format</span>
        <Select value={format} onValueChange={(value) => setFormatOverride(value as OutputFormat)}>
          <SelectTrigger size="sm" className="w-full min-w-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EXPORT_FORMATS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {showBackground ? (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-[11px]">Composite background</span>
          <div className="grid grid-cols-5 gap-1">
            {BACKGROUND_SWATCHES.map((swatch) => {
              const selected =
                (background.kind === "solid" && background.hex.toLowerCase() === swatch.hex.toLowerCase()) ||
                (background.kind === "transparent" && swatch.hex === BACKGROUND_PRESETS.black);
              return (
                <button
                  key={swatch.label}
                  type="button"
                  title={swatch.label}
                  disabled={!clip}
                  onClick={() => chooseBackground({ kind: "solid", hex: swatch.hex })}
                  className={cn(
                    "flex h-7 items-center justify-center rounded border transition-colors",
                    selected ? "border-primary ring-primary/30 ring-1" : "border-border hover:border-foreground/40",
                  )}
                >
                  <span className="border-border size-3.5 rounded-sm border" style={{ backgroundColor: swatch.hex }} />
                </button>
              );
            })}
            <label title="Custom color" className="border-border hover:border-foreground/40 flex h-7 cursor-pointer items-center justify-center rounded border">
              <input
                type="color"
                aria-label="Custom background color"
                disabled={!clip}
                value={background.kind === "solid" ? background.hex : BACKGROUND_PRESETS.black}
                onChange={(event) => chooseBackground({ kind: "solid", hex: event.target.value })}
                className="size-4 cursor-pointer border-0 bg-transparent p-0"
              />
            </label>
          </div>
        </div>
      ) : null}
      <p className="text-muted-foreground text-[10px]">{formatDescription(format)}</p>
      {videoOutput ? (
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-muted-foreground">Copy original audio{!hasAudioStream && clip?.probe ? " (none)" : ""}</span>
          <Switch
            className="after:inset-x-0"
            disabled={!clip || !hasAudioStream}
            checked={hasAudioStream ? includeAudio : false}
            onCheckedChange={setAudioOverride}
          />
        </div>
      ) : null}
      {clip ? (
        <div className="text-muted-foreground flex items-center justify-between gap-2 text-[10px] tabular-nums">
          <span>
            {clip.probe ? `${clip.probe.width}×${clip.probe.height}` : "reading"} · {frameCount} frames
          </span>
          <span className="min-w-0 truncate" title={previewName}>
            {previewName}
          </span>
        </div>
      ) : null}
      {validationError ? <p className="text-muted-foreground text-[11px]">{validationError}</p> : null}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <Button size="sm" className="flex-1" disabled={Boolean(validationError) || busy || running} onClick={() => void enqueue()}>
            {running ? "Exporting…" : "Export video"}
          </Button>
          {running ? (
            <Button size="sm" variant="outline" onClick={cancel}>
              Cancel
            </Button>
          ) : null}
        </div>
        {running ? (
          <div className="flex flex-col gap-1">
            {jobPercent !== null ? <Progress value={jobPercent} className="h-1.5" /> : null}
            <span className="text-muted-foreground text-[10px] tabular-nums">
              {live && live.jobId === jobId ? `${live.stage} · frame ${live.frame}/${live.total}` : jobState}
              {jobPercent !== null ? ` · ${jobPercent}%` : ""}
              {live && live.jobId === jobId && live.etaSec > 0 ? ` · ${Math.ceil(live.etaSec)}s left` : ""}
            </span>
          </div>
        ) : null}
        {jobVisible && jobState === "failed" && jobError ? <p className="text-destructive text-[10px]">{jobError}</p> : null}
        {lastOutput && !running ? (
          <Button
            size="sm"
            variant="secondary"
            className="justify-between"
            onClick={() => void request("outputs:reveal", { path: lastOutput.path }).catch(() => undefined)}
          >
            <span className="truncate">Show last export</span>
            <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">{Math.max(1, Math.round(lastOutput.bytes / 1048576))} MB</span>
          </Button>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-[10px]" title={settings?.outputDir ?? undefined}>
          {settings?.outputDir ?? "Default exports folder"}
        </span>
        <Button
          size="xs"
          variant="outline"
          className="shrink-0"
          onClick={() => {
            void request("files:chooseDir", { kind: "output" })
              .then((result) => {
                if (!result.path) return;
                return request("settings:update", { outputDir: result.path }).then((next) => setSettings(next));
              })
              .catch(() => undefined);
          }}
        >
          Folder
        </Button>
      </div>
    </div>
  );
}
