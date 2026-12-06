"use client";

import { AlertTriangle, Film, MoreHorizontal, RotateCcw } from "lucide-react";
import type { ClipSummary } from "@shared/clip-dto";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { request } from "@/lib/ipc";
import { useAppStore } from "@/lib/store";
import { humanError } from "@/lib/errors";
import { toast } from "sonner";
import { frameCountLabel } from "../viewer/format";

function statusLabel(clip: ClipSummary): string {
  if (clip.missing) return "source missing";
  if (clip.proxyState === "failed") return "preview failed";
  if (clip.proxyState === "queued" || clip.proxyState === "running") return "preparing";
  if (clip.proxyState === "none") return "needs preview";
  if (clip.proxyState === "ready" && clip.status === "new") return "ready";
  return clip.status;
}

export function ClipList() {
  const clips = useAppStore((state) => state.clips);
  const selectedId = useAppStore((state) => state.selectedId);
  const progress = useAppStore((state) => state.progress);
  const setSelected = useAppStore((state) => state.setSelected);
  const removeClip = useAppStore((state) => state.removeClip);

  const remove = (clip: ClipSummary) => {
    void removeClip(clip.id).catch((error: unknown) => toast.error(humanError(error)));
  };

  const reveal = (clip: ClipSummary) => {
    void request("clips:reveal", { id: clip.id }).catch((error: unknown) => toast.error(humanError(error)));
  };

  const retry = (clip: ClipSummary) => {
    void request("clips:prepare", { id: clip.id }).catch((error: unknown) => toast.error(humanError(error)));
  };

  if (clips.length === 0) {
    return (
      <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs">
        <Film className="size-5 opacity-50" />
        <p>No clips yet.</p>
        <p className="opacity-70">Drop video files here or use Import.</p>
      </div>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex w-full min-w-0 flex-col gap-1 p-2">
        {clips.map((clip) => {
          const live = progress[clip.id];
          const percent = live && !live.done ? Math.round(live.percent * 100) : clip.proxyState === "ready" ? 100 : 0;
          const active = clip.id === selectedId;
          return (
            <div
              key={clip.id}
              className={cn(
                "group flex cursor-pointer items-center gap-2 rounded-md border border-transparent p-1.5 text-left transition-colors",
                active ? "bg-accent border-border" : "hover:bg-accent/50",
              )}
              onClick={() => setSelected(clip.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "Enter") setSelected(clip.id);
              }}
            >
              <div className="bg-muted relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded">
                {clip.thumbnailUrl ? (
                  <img src={clip.thumbnailUrl} alt="" className="size-full object-cover" draggable={false} />
                ) : (
                  <Film className="text-muted-foreground size-4" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1">
                  {clip.missing ? <AlertTriangle className="text-destructive size-3 shrink-0" /> : null}
                  <p className="min-w-0 truncate text-xs font-medium">{clip.name}</p>
                </div>
                <p className="text-muted-foreground truncate text-[11px] tabular-nums">
                  {clip.probe ? `${clip.probe.width}×${clip.probe.height} · ${(clip.probe.fps.num / clip.probe.fps.den).toFixed(2)} fps` : "reading metadata"}
                </p>
                <p className="text-muted-foreground truncate text-[11px] tabular-nums">
                  {clip.probe ? frameCountLabel(clip.probe.frameCount) : ""}
                </p>
                <div className="mt-1 flex items-center gap-1.5">
                  <Badge variant={clip.missing || clip.proxyState === "failed" ? "destructive" : "secondary"} className="h-4 px-1 text-[10px]">
                    {statusLabel(clip)}
                  </Badge>
                  {clip.proxyState !== "ready" && !clip.missing ? (
                    live && !live.done ? (
                      <span className="text-muted-foreground text-[10px] tabular-nums">{Math.round(percent)}%</span>
                    ) : (
                      <Progress value={percent} className="h-1 flex-1" />
                    )
                  ) : null}
                  {!clip.missing && (clip.proxyState === "failed" || clip.proxyState === "none") ? (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      className="ml-auto"
                      title="Rebuild preview"
                      aria-label="Rebuild preview"
                      onClick={(event) => {
                        event.stopPropagation();
                        retry(clip);
                      }}
                    >
                      <RotateCcw className="size-3" />
                    </Button>
                  ) : null}
                </div>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem onSelect={() => retry(clip)}>Rebuild proxy</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => reveal(clip)}>Reveal in folder</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => remove(clip)}>
                    Remove clip
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}
