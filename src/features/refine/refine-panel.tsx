"use client";

import { RotateCcw } from "lucide-react";
import { DEFAULT_EDGE_PARAMS } from "@shared/refine-params";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useRefineStore } from "@/lib/refine-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";

export function RefinePanel() {
  const clip = useAppStore(selectSelectedClip);
  const entry = useRefineStore((state) => state.getForClip(clip?.id ?? null));
  const previewBusy = useRefineStore((state) => state.previewBusy);
  const updateRefine = useRefineStore((state) => state.updateRefine);
  const updateEdge = useRefineStore((state) => state.updateEdge);
  const refine = entry.refine;
  const disabled = !clip;

  const reset = () => {
    if (!clip) return;
    updateRefine(clip.id, {
      tier: "balanced",
      hairDetail: 0.5,
      decontaminate: true,
      edge: { ...DEFAULT_EDGE_PARAMS },
    });
  };

  return (
    <div className="flex flex-col gap-2.5 p-2.5">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">Edges & Matte</span>
        <div className="flex items-center gap-1">
          {previewBusy ? <span className="text-muted-foreground text-[10px]">refining…</span> : null}
          <Button variant="ghost" size="icon-xs" disabled={disabled} onClick={reset} title="Reset edge adjustments">
            <RotateCcw className="size-3" />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1 rounded-md border p-0.5">
        <button
          type="button"
          disabled={disabled}
          onClick={() => clip && updateRefine(clip.id, { tier: "balanced", hairDetail: 0.5 })}
          className={cn(
            "rounded px-2 py-1 text-[11px] font-medium transition-colors",
            refine.tier !== "best" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          Standard
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => clip && updateRefine(clip.id, { tier: "best", hairDetail: 0.85 })}
          className={cn(
            "rounded px-2 py-1 text-[11px] font-medium transition-colors",
            refine.tier === "best" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          Hair Detail (AI)
        </button>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-muted-foreground">Edge shift</span>
          <span className="font-mono text-[10px] tabular-nums">
            {refine.edge.shrinkGrowPx > 0 ? "+" : ""}
            {refine.edge.shrinkGrowPx.toFixed(1)} px
          </span>
        </div>
        <Slider
          disabled={disabled}
          value={[refine.edge.shrinkGrowPx]}
          min={-10}
          max={10}
          step={0.5}
          onValueChange={(v) => {
            const val = Array.isArray(v) ? v[0] : v;
            if (clip && typeof val === "number") updateEdge(clip.id, { shrinkGrowPx: val });
          }}
        />
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-muted-foreground">Feather</span>
          <span className="font-mono text-[10px] tabular-nums">{refine.edge.featherPx.toFixed(1)} px</span>
        </div>
        <Slider
          disabled={disabled}
          value={[refine.edge.featherPx]}
          min={0}
          max={15}
          step={0.5}
          onValueChange={(v) => {
            const val = Array.isArray(v) ? v[0] : v;
            if (clip && typeof val === "number") updateEdge(clip.id, { featherPx: val });
          }}
        />
      </div>

      <div className="flex items-center justify-between text-[11px]">
        <span className="text-muted-foreground">Spill cleanup</span>
        <Switch
          className="after:inset-x-0"
          disabled={disabled}
          checked={refine.decontaminate}
          onCheckedChange={(checked) => clip && updateRefine(clip.id, { decontaminate: checked })}
        />
      </div>
    </div>
  );
}
