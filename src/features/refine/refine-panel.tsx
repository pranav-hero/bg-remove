"use client";

import { useEffect, useRef } from "react";
import { RotateCcw } from "lucide-react";
import { BACKGROUND_PRESETS } from "@shared/background";
import { DEFAULT_EDGE_PARAMS, EDGE_PARAM_RANGES } from "@shared/refine-params";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { engineCall } from "@/lib/engine-port";
import { useObjectsStore } from "@/lib/objects-store";
import { useRefineStore } from "@/lib/refine-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";

function ControlSlider({
  label,
  value,
  min,
  max,
  step,
  unit,
  disabled,
  onChange,
  onReset,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
  onChange: (val: number) => void;
  onReset: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-muted-foreground">{label}</span>
        <div className="flex items-center gap-1">
          <span className="tabular-nums">
            {value}
            {unit ?? ""}
          </span>
          <button type="button" aria-label={`Reset ${label}`} disabled={disabled} onClick={onReset} className="text-muted-foreground hover:text-foreground">
            <RotateCcw className="size-2.5" />
          </button>
        </div>
      </div>
      <Slider
        value={[value]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={(v) => onChange(Array.isArray(v) ? (v[0] ?? value) : v)}
      />
    </div>
  );
}

export function RefinePanel() {
  const clip = useAppStore(selectSelectedClip);
  const clips = useAppStore((state) => state.clips);
  const frame = useAppStore((state) => state.viewer.frame);
  const updateViewer = useAppStore((state) => state.updateViewer);
  const activeObjectId = useObjectsStore((state) => state.activeObjectId);
  const byClip = useRefineStore((state) => state.byClip);
  const previewBusy = useRefineStore((state) => state.previewBusy);
  const updateRefine = useRefineStore((state) => state.updateRefine);
  const updateEdge = useRefineStore((state) => state.updateEdge);
  const applyPreset = useRefineStore((state) => state.applyPreset);
  const setBackground = useRefineStore((state) => state.setBackground);
  const applyToAllClips = useRefineStore((state) => state.applyToAllClips);
  const setPreviewBusy = useRefineStore((state) => state.setPreviewBusy);
  const setPreview = useRefineStore((state) => state.setPreview);
  const bumpEpoch = useRefineStore((state) => state.bumpEpoch);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const entry = clip ? (byClip[clip.id] ?? useRefineStore.getState().getForClip(clip.id)) : useRefineStore.getState().getForClip(null);
  const { refine, background } = entry;
  const disabled = !clip;

  useEffect(() => {
    if (!clip || !activeObjectId || clip.proxyState !== "ready") return;
    if (timerRef.current) clearTimeout(timerRef.current);
    const epoch = bumpEpoch();
    timerRef.current = setTimeout(() => {
      setPreviewBusy(true);
      void engineCall<{ skipped: boolean; roi?: { x: number; y: number; width: number; height: number }; alpha?: Float32Array }>(
        "refine:previewFrame",
        { clipId: clip.id, objectId: activeObjectId, frame, refine },
      )
        .then((result) => {
          if (useRefineStore.getState().previewEpoch !== epoch) return;
          if (result.skipped || !result.roi || !result.alpha) {
            setPreview(null);
            return;
          }
          setPreview({ clipId: clip.id, objectId: activeObjectId, frame, roi: result.roi, alpha: result.alpha });
        })
        .catch(() => undefined)
        .finally(() => {
          if (useRefineStore.getState().previewEpoch === epoch) {
            setPreviewBusy(false);
          }
        });
    }, 120);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [clip, activeObjectId, frame, refine, bumpEpoch, setPreviewBusy, setPreview]);

  const onRefineChange = (patch: Parameters<typeof updateRefine>[1]) => {
    if (!clip) return;
    updateRefine(clip.id, patch);
    if (useAppStore.getState().viewer.mode === "source") updateViewer({ mode: "cutout" });
  };

  const onEdgeChange = (patch: Parameters<typeof updateEdge>[1]) => {
    if (!clip) return;
    updateEdge(clip.id, patch);
    if (useAppStore.getState().viewer.mode === "source") updateViewer({ mode: "cutout" });
  };

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-3 p-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium">Refine</span>
          {previewBusy ? <span className="text-muted-foreground text-[10px]">updating…</span> : null}
        </div>
        <div className="flex items-center gap-1">
          <Button size="xs" variant="outline" disabled={disabled} onClick={() => clip && applyPreset(clip.id, "clean")}>
            Clean
          </Button>
          <Button size="xs" variant="outline" disabled={disabled} onClick={() => clip && applyPreset(clip.id, "hair")}>
            Hair
          </Button>
          <Button size="xs" variant="outline" disabled={disabled} onClick={() => clip && applyPreset(clip.id, "soft")}>
            Soft
          </Button>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-[11px]">Quality</span>
          <Select value={refine.tier} disabled={disabled} onValueChange={(v) => onRefineChange({ tier: v as "fast" | "balanced" | "best" })}>
            <SelectTrigger size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="fast">Fast</SelectItem>
              <SelectItem value="balanced">Balanced</SelectItem>
              <SelectItem value="best">Best</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <ControlSlider
          label="Hair detail"
          value={refine.hairDetail}
          min={0}
          max={1}
          step={0.05}
          disabled={disabled || refine.tier === "fast"}
          onChange={(v) => onRefineChange({ hairDetail: v })}
          onReset={() => onRefineChange({ hairDetail: 0.5 })}
        />
        <ControlSlider
          label="Shrink / grow"
          value={refine.edge.shrinkGrowPx}
          {...EDGE_PARAM_RANGES.shrinkGrowPx}
          unit=" px"
          disabled={disabled}
          onChange={(v) => onEdgeChange({ shrinkGrowPx: v })}
          onReset={() => onEdgeChange({ shrinkGrowPx: DEFAULT_EDGE_PARAMS.shrinkGrowPx })}
        />
        <ControlSlider
          label="Feather"
          value={refine.edge.featherPx}
          {...EDGE_PARAM_RANGES.featherPx}
          unit=" px"
          disabled={disabled}
          onChange={(v) => onEdgeChange({ featherPx: v })}
          onReset={() => onEdgeChange({ featherPx: DEFAULT_EDGE_PARAMS.featherPx })}
        />
        <ControlSlider
          label="Softness"
          value={refine.edge.softness}
          {...EDGE_PARAM_RANGES.softness}
          disabled={disabled}
          onChange={(v) => onEdgeChange({ softness: v })}
          onReset={() => onEdgeChange({ softness: DEFAULT_EDGE_PARAMS.softness })}
        />
        <ControlSlider
          label="Clip black"
          value={refine.edge.clipBlack}
          {...EDGE_PARAM_RANGES.clipBlack}
          disabled={disabled}
          onChange={(v) => onEdgeChange({ clipBlack: v })}
          onReset={() => onEdgeChange({ clipBlack: DEFAULT_EDGE_PARAMS.clipBlack })}
        />
        <ControlSlider
          label="Clip white"
          value={refine.edge.clipWhite}
          {...EDGE_PARAM_RANGES.clipWhite}
          disabled={disabled}
          onChange={(v) => onEdgeChange({ clipWhite: v })}
          onReset={() => onEdgeChange({ clipWhite: DEFAULT_EDGE_PARAMS.clipWhite })}
        />
        <ControlSlider
          label="Smooth"
          value={refine.edge.smoothPx}
          {...EDGE_PARAM_RANGES.smoothPx}
          unit=" px"
          disabled={disabled}
          onChange={(v) => onEdgeChange({ smoothPx: v })}
          onReset={() => onEdgeChange({ smoothPx: DEFAULT_EDGE_PARAMS.smoothPx })}
        />
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-muted-foreground">Decontaminate</span>
          <Switch checked={refine.decontaminate} disabled={disabled} onCheckedChange={(v) => onRefineChange({ decontaminate: v })} />
        </div>
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-muted-foreground">Stabilizer (render)</span>
          <Switch checked={refine.stabilize} disabled={disabled} onCheckedChange={(v) => onRefineChange({ stabilize: v })} />
        </div>
        <Separator />
        <span className="text-xs font-medium">Background</span>
        <Select
          value={background.kind}
          disabled={disabled}
          onValueChange={(v) => {
            if (!clip) return;
            if (v === "transparent") setBackground(clip.id, { kind: "transparent" });
            else setBackground(clip.id, { kind: "solid", hex: BACKGROUND_PRESETS.green });
          }}
        >
          <SelectTrigger size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="transparent">Transparent</SelectItem>
            <SelectItem value="solid">Solid Color</SelectItem>
          </SelectContent>
        </Select>
        {background.kind === "solid" ? (
          <div className="flex items-center gap-1.5">
            {Object.entries(BACKGROUND_PRESETS).map(([name, hex]) => (
              <button
                key={name}
                type="button"
                aria-label={name}
                onClick={() => clip && setBackground(clip.id, { kind: "solid", hex })}
                className="size-5 rounded border"
                style={{ backgroundColor: hex }}
              />
            ))}
            <Input
              value={background.hex}
              className="h-6 w-20 px-1.5 font-mono text-[11px]"
              onChange={(e) => clip && setBackground(clip.id, { kind: "solid", hex: e.target.value })}
            />
          </div>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || clips.length < 2}
          onClick={() => clip && applyToAllClips(clips.map((c) => c.id), clip.id)}
        >
          Apply to all clips
        </Button>
      </div>
    </ScrollArea>
  );
}
