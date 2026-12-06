"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { JobProgressInfo, JobRecord } from "@shared/job";
import { formatOutputName, resolveScopedObjectLabel } from "@shared/output-naming";
import type { ExportScope, OutputFormat } from "@shared/output-naming";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { humanError } from "@/lib/errors";
import { request, useIpcEvent } from "@/lib/ipc";
import { toStoredObjects, useObjectsStore } from "@/lib/objects-store";
import { useRefineStore } from "@/lib/refine-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { toast } from "sonner";

export function OutputPanel() {
  const clip = useAppStore(selectSelectedClip);
  const viewer = useAppStore((state) => state.viewer);
  const objects = useObjectsStore((state) => state.objects);
  const activeObjectId = useObjectsStore((state) => state.activeObjectId);
  const refineEntry = useRefineStore((state) => state.getForClip(clip?.id ?? null));
  const settings = useAppStore((state) => state.settings);
  const setSettings = useAppStore((state) => state.setSettings);
  const [outputs, setOutputs] = useState<Array<{ id: string; path: string; kind: string; bytes: number }>>([]);

  const [format, setFormat] = useState<OutputFormat>(settings?.exportOptions.format ?? "prores4444");
  const [scope, setScope] = useState<ExportScope>(settings?.exportOptions.scope ?? "combined");
  const [bitDepth, setBitDepth] = useState<"auto" | "8" | "16">(settings?.exportOptions.bitDepth ?? "auto");
  const [includeAudio, setIncludeAudio] = useState(settings?.exportOptions.includeAudio ?? true);
  const [template, setTemplate] = useState(settings?.exportOptions.template ?? "{clip}_{object}_{format}_{date}");
  const hydrated = useRef(settings !== null);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobClipId, setJobClipId] = useState<string | null>(null);
  const [jobState, setJobState] = useState<string | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const [live, setLive] = useState<JobProgressInfo | null>(null);

  const refreshOutputs = useCallback(() => {
    void request("outputs:list", { jobId: null })
      .then((result) => setOutputs(result.outputs as Array<{ id: string; path: string; kind: string; bytes: number }>))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshOutputs();
  }, [refreshOutputs]);

  useEffect(() => {
    if (hydrated.current || !settings) return;
    hydrated.current = true;
    setFormat(settings.exportOptions.format);
    setScope(settings.exportOptions.scope);
    setBitDepth(settings.exportOptions.bitDepth);
    setIncludeAudio(settings.exportOptions.includeAudio);
    setTemplate(settings.exportOptions.template);
  }, [settings]);

  useIpcEvent("outputs:changed", refreshOutputs);
  useIpcEvent("jobs:progress", (payload) => {
    setLive((current) => (payload.jobId === jobId ? payload : current));
  });
  useIpcEvent("jobs:changed", () => {
    if (!jobId) return;
    void request("jobs:list", {})
      .then((result) => {
        const job = (result.jobs as JobRecord[]).find((entry) => entry.id === jobId);
        if (!job) return;
        setJobState(job.state);
        setJobError(job.error);
        if (job.state === "done") refreshOutputs();
      })
      .catch(() => undefined);
  });

  const activeObj = objects.find((o) => o.id === activeObjectId) ?? objects[0];
  const frameCount = Math.max(1, viewer.outPoint - viewer.inPoint + 1);
  const promptedObjects = objects.filter((object) => object.prompts.length > 0);
  const qualityLabel =
    refineEntry.refine.tier === "fast" ? "Fast" : refineEntry.refine.tier === "best" ? "Best" : "Balanced";
  const videoOutput = format === "prores4444" || format === "prores4444xq" || format === "matte-mov" || format === "prores422hq" || format === "h264" || format === "h265";

  const previewName = formatOutputName(template, {
    clip: clip?.name.replace(/\.[^.]+$/, "") ?? "clip",
    object: resolveScopedObjectLabel(scope, activeObj?.name),
    format,
  });

  const validationError = !clip
    ? "Select a clip first."
    : clip.missing
      ? "Source file is missing."
      : promptedObjects.length === 0
        ? "Add a prompt to an object before exporting."
        : null;

  const enqueue = async () => {
    if (!clip || validationError) return;
    setBusy(true);
    setJobError(null);
    try {
      await request("settings:update", { exportOptions: { format, scope, bitDepth, includeAudio, template } });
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
          includeAudio,
          outputName: previewName,
          template,
          startFrame: viewer.inPoint,
          endFrame: viewer.outPoint,
          refine: refineEntry.refine,
          background: refineEntry.background,
        },
      })) as { job: JobRecord };
      setJobId(job.id);
      setJobClipId(clip.id);
      setJobState(job.state);
      setLive(null);
      toast.success(`Export started: ${previewName}`);
      window.setTimeout(() => void request("jobs:list", {})
        .then((result) => {
          const current = (result.jobs as JobRecord[]).find((entry) => entry.id === job.id);
          if (!current) return;
          setJobState(current.state);
          setJobError(current.error);
        })
        .catch(() => undefined), 1500);
    } catch (error) {
      toast.error(humanError(error));
    } finally {
      setBusy(false);
    }
  };

  const jobVisible = Boolean(clip) && jobClipId === clip?.id;
  const running = jobVisible && (jobState === "queued" || jobState === "running" || jobState === "paused");
  const jobPercent = live ? Math.round(live.percent * 100) : null;
  const latest = outputs[0];

  const cancel = () => {
    if (!jobId) return;
    void request("jobs:control", { id: jobId, action: "cancel" }).catch((error: unknown) =>
      toast.error(humanError(error)),
    );
  };

  return (
    <ScrollArea className="h-full w-full">
      <div className="flex min-w-0 flex-col gap-3 p-2">
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-[11px]">Format</span>
          <Select value={format} onValueChange={(v) => setFormat(v as OutputFormat)}>
            <SelectTrigger size="sm" className="w-full min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="prores4444">ProRes 4444 + alpha (.mov)</SelectItem>
              <SelectItem value="prores4444xq">ProRes 4444 XQ + alpha (.mov)</SelectItem>
              <SelectItem value="png16">PNG 16-bit RGBA sequence</SelectItem>
              <SelectItem value="tiff16">TIFF 16-bit RGBA sequence</SelectItem>
              <SelectItem value="exr16">EXR half-float RGBA sequence</SelectItem>
              <SelectItem value="matte-seq">Matte 16-bit gray sequence</SelectItem>
              <SelectItem value="matte-mov">Matte ProRes 4444 (.mov)</SelectItem>
              <SelectItem value="prores422hq">Composite ProRes 422 HQ (.mov)</SelectItem>
              <SelectItem value="h264">Composite H.264 (.mp4)</SelectItem>
              <SelectItem value="h265">Composite H.265 (.mp4)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid min-w-0 grid-cols-2 gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-muted-foreground text-[11px]">Scope</span>
            <Select value={scope} onValueChange={(v) => setScope(v as ExportScope)}>
              <SelectTrigger size="sm" className="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="combined">Combined alpha</SelectItem>
                <SelectItem value="per-object">Per object</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-muted-foreground text-[11px]">Bit depth</span>
            <Select value={bitDepth} onValueChange={(v) => setBitDepth(v as "auto" | "8" | "16")}>
              <SelectTrigger size="sm" className="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">Auto (source)</SelectItem>
                <SelectItem value="8">8-bit</SelectItem>
                <SelectItem value="16">16-bit</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {videoOutput ? (
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-muted-foreground min-w-0 truncate">Copy original audio</span>
            <Switch checked={includeAudio} onCheckedChange={setIncludeAudio} />
          </div>
        ) : null}
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-[11px]">Filename template</span>
          <Input value={template} onChange={(e) => setTemplate(e.target.value)} className="h-7 font-mono text-[11px]" />
          <span className="text-muted-foreground truncate font-mono text-[10px]">{previewName}</span>
        </div>
        {clip ? (
          <div className="text-muted-foreground flex min-w-0 items-center justify-between gap-2 border px-2 py-1 text-[10px] tabular-nums">
            <span className="shrink-0">
              {clip.probe ? `${clip.probe.width}×${clip.probe.height}` : "no probe"} · {frameCount} frames
            </span>
            <span className="truncate">Quality: {qualityLabel}</span>
          </div>
        ) : null}
        {validationError ? <p className="text-muted-foreground text-[11px]">{validationError}</p> : null}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              className="flex-1"
              disabled={Boolean(validationError) || busy || running}
              onClick={() => void enqueue()}
            >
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
                {live ? `${live.stage} · frame ${live.frame}/${live.total}` : jobState}
                {jobPercent !== null ? ` · ${jobPercent}%` : ""}
                {live && live.etaSec > 0 ? ` · ${Math.ceil(live.etaSec)}s left` : ""}
              </span>
            </div>
          ) : null}
          {jobVisible && jobState === "failed" && jobError ? <p className="text-destructive text-[10px]">{jobError}</p> : null}
          {latest && !running ? (
            <Button size="sm" variant="secondary" onClick={() => void request("outputs:reveal", { path: latest.path }).catch(() => undefined)}>
              Show last export
            </Button>
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-[11px]">Export folder</span>
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-muted-foreground min-w-0 flex-1 truncate text-[10px]" title={settings?.outputDir ?? undefined}>
              {settings?.outputDir ?? "Default (app exports folder)"}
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
              Choose
            </Button>
          </div>
        </div>
        {outputs.length > 0 ? (
          <div className="flex flex-col gap-1 border-t pt-2">
            <span className="text-muted-foreground text-[11px]">Recent exports</span>
            {outputs.slice(0, 6).map((output) => (
              <button
                key={output.id}
                type="button"
                title={output.path}
                onClick={() => void request("outputs:reveal", { path: output.path }).catch(() => undefined)}
                className="hover:bg-accent flex items-center justify-between gap-2 rounded px-1 py-0.5 text-left text-[10px]"
              >
                <span className="min-w-0 flex-1 truncate">{output.path.split(/[\\/]/).pop()}</span>
                <span className="text-muted-foreground tabular-nums">{Math.max(1, Math.round(output.bytes / 1048576))} MB</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </ScrollArea>
  );
}
