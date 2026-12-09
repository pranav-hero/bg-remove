"use client";

import { Scissors, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { humanError } from "@/lib/errors";
import { useAppStore } from "@/lib/store";
import { toast } from "sonner";
import { ImportZone } from "../clips/import-zone";

export function TopBar() {
  const engineStatus = useAppStore((state) => state.engineStatus);
  const clips = useAppStore((state) => state.clips);
  const selectedId = useAppStore((state) => state.selectedId);
  const setSelected = useAppStore((state) => state.setSelected);
  const removeClip = useAppStore((state) => state.removeClip);

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
      <div className="flex shrink-0 items-center gap-2">
        <Scissors className="text-primary size-4" />
        <span className="text-xs font-semibold tracking-tight">BG Remover</span>
      </div>
      <div className="bg-border mx-1 h-5 w-px shrink-0" />
      <ImportZone />

      {clips.length > 0 ? (
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
          {clips.map((entry) => {
            const active = entry.id === selectedId;
            return (
              <div
                key={entry.id}
                onClick={() => setSelected(entry.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelected(entry.id);
                  }
                }}
                title={entry.name}
                className={cn(
                  "group flex max-w-48 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors",
                  active
                    ? "bg-accent border-primary/40 text-foreground font-medium"
                    : "border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    entry.missing || entry.proxyState === "failed"
                      ? "bg-destructive"
                      : entry.status === "tracked" || entry.status === "done"
                        ? "bg-emerald-500"
                        : entry.proxyState === "ready"
                          ? "bg-sky-400"
                          : "bg-amber-400 animate-pulse",
                  )}
                />
                <span className="truncate">{entry.name}</span>
                <button
                  type="button"
                  title="Remove clip"
                  aria-label={`Remove ${entry.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    void removeClip(entry.id).catch((error: unknown) => toast.error(humanError(error)));
                  }}
                  className="text-muted-foreground hover:text-foreground ml-0.5 rounded p-0.5 opacity-70 transition-opacity group-hover:opacity-100"
                >
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      {engineStatus === "starting" ? (
        <span className="text-muted-foreground ml-auto shrink-0 text-[11px]">Starting AI…</span>
      ) : engineStatus === "failed" ? (
        <span className="text-destructive ml-auto flex shrink-0 items-center gap-1.5 text-[11px] font-medium">
          <span className="bg-destructive size-1.5 rounded-full" />
          Engine error
        </span>
      ) : null}
    </header>
  );
}
