"use client";

import { Trash2, Upload } from "lucide-react";
import type { ClipSummary } from "@shared/clip-dto";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { humanError } from "@/lib/errors";
import { request } from "@/lib/ipc";
import { useAppStore } from "@/lib/store";
import { toast } from "sonner";

export function ViewerEmptyState({ clip, buildingPercent }: { clip: ClipSummary | null; buildingPercent: number | null }) {
  const importPaths = useAppStore((state) => state.importPaths);
  const removeClip = useAppStore((state) => state.removeClip);
  const choose = () => {
    void request("clips:choose", {})
      .then((result) => importPaths(result.paths))
      .catch((error: unknown) => toast.error(humanError(error)));
  };
  if (!clip) {
    return (
      <button
        type="button"
        onClick={choose}
        className="border-border/80 hover:border-primary/60 hover:bg-card/60 flex max-w-sm cursor-pointer flex-col items-center gap-2.5 rounded-xl border border-dashed px-8 py-7 text-center transition-colors"
      >
        <div className="bg-muted flex size-10 items-center justify-center rounded-full">
          <Upload className="text-muted-foreground size-5" />
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-foreground text-sm font-medium">Drop a video here or click to browse</p>
          <p className="text-muted-foreground text-xs">MP4, MOV, MKV, or WebM up to 4K</p>
        </div>
      </button>
    );
  }
  return (
    <div className="text-muted-foreground flex w-68 flex-col items-center gap-2.5 p-6 text-center text-xs">
      <p className="text-foreground text-sm font-medium">
        {clip.missing ? "Source file missing" : buildingPercent !== null ? `Preparing video… ${buildingPercent}%` : "Preparing video…"}
      </p>
      {buildingPercent !== null && !clip.missing ? <Progress value={buildingPercent} className="h-1.5 w-full" /> : null}
      {clip.proxyState === "failed" && !clip.missing ? <p className="text-destructive">{clip.error ?? "Preview build failed."}</p> : null}
      {clip.missing ? <p className="text-destructive">Source file was moved or deleted.</p> : null}
      <div className="flex items-center gap-2">
        {clip.proxyState !== "running" && clip.proxyState !== "queued" && !clip.missing ? (
          <Button size="sm" variant="outline" onClick={() => void request("clips:prepare", { id: clip.id }).catch(() => undefined)}>
            Retry preview
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void removeClip(clip.id).catch((error: unknown) => toast.error(humanError(error)))}
        >
          <Trash2 data-icon="inline-start" />
          Remove clip
        </Button>
      </div>
    </div>
  );
}
