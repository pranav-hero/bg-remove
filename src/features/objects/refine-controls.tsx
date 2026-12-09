"use client";

import type { RefineSettings } from "@shared/refine-params";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { useRefineStore } from "@/lib/refine-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";

const QUALITY_OPTIONS: Array<{ id: RefineSettings["tier"]; label: string; hint: string }> = [
  { id: "fast", label: "Fast", hint: "Direct cutout with soft feathering." },
  { id: "balanced", label: "Balanced", hint: "Edge-aware refinement for crisp hair and borders." },
  { id: "best", label: "Ultra AI", hint: "Neural matting pass during final export for complex hair." },
];

export function RefineControls() {
  const clip = useAppStore(selectSelectedClip);
  const entry = useRefineStore((state) => state.getForClip(clip?.id ?? null));
  const previewBusy = useRefineStore((state) => state.previewBusy);
  const updateRefine = useRefineStore((state) => state.updateRefine);
  const updateEdge = useRefineStore((state) => state.updateEdge);

  const selectedTier = QUALITY_OPTIONS.find((item) => item.id === entry.refine.tier) ?? QUALITY_OPTIONS[1]!;

  return (
    <div className="flex flex-col gap-2.5 border-b p-3">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">2. Refine Edges</span>
        {previewBusy ? <span className="text-muted-foreground text-[10px]">Refining…</span> : null}
      </div>

      <div className="bg-muted/50 grid grid-cols-3 gap-0.5 rounded-md border p-0.5">
        {QUALITY_OPTIONS.map((item) => {
          const active = entry.refine.tier === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={!clip}
              onClick={() => clip && updateRefine(clip.id, { tier: item.id })}
              className={cn(
                "h-7 rounded-[5px] text-[11px] font-medium transition-colors disabled:opacity-45",
                active ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <p className="text-muted-foreground text-[10px] leading-snug">{selectedTier.hint}</p>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-muted-foreground">Edge softness</span>
          <span className="font-mono text-[10px] tabular-nums">{entry.refine.edge.featherPx.toFixed(1)}px</span>
        </div>
        <Slider
          value={[entry.refine.edge.featherPx]}
          min={0}
          max={6}
          step={0.5}
          disabled={!clip}
          onValueChange={(value) => {
            if (!clip) return;
            updateEdge(clip.id, { featherPx: Array.isArray(value) ? (value[0] ?? 1) : value });
          }}
        />
      </div>

      <label className="flex cursor-pointer items-center justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">Clean color spill</span>
        <input
          type="checkbox"
          disabled={!clip}
          checked={entry.refine.decontaminate}
          onChange={(event) => clip && updateRefine(clip.id, { decontaminate: event.target.checked })}
          className="accent-primary size-3.5 cursor-pointer rounded"
        />
      </label>
    </div>
  );
}
