"use client";

import { Eraser, Hand, MousePointer2, Paintbrush, Redo2, Square, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";
import type { ToolMode } from "@/lib/objects-store";

const tools: Array<{ id: ToolMode; label: string; shortcut: string; Icon: typeof MousePointer2 }> = [
  { id: "select", label: "Smart Select", shortcut: "V", Icon: MousePointer2 },
  { id: "box", label: "Box Select", shortcut: "B", Icon: Square },
  { id: "brush-add", label: "Brush Add", shortcut: "P", Icon: Paintbrush },
  { id: "brush-erase", label: "Brush Erase", shortcut: "E", Icon: Eraser },
  { id: "hand", label: "Hand Pan", shortcut: "H", Icon: Hand },
];

export function SelectionToolbar() {
  const selectedClipId = useAppStore((state) => state.selectedId);
  const tool = useObjectsStore((state) => state.tool);
  const brushSize = useObjectsStore((state) => state.brushSize);
  const brushHardness = useObjectsStore((state) => state.brushHardness);
  const canUndo = useObjectsStore((state) => state.past.length > 0);
  const canRedo = useObjectsStore((state) => state.future.length > 0);
  const embeddingBusy = useObjectsStore((state) => state.embeddingBusy);
  const setTool = useObjectsStore((state) => state.setTool);
  const setBrushSize = useObjectsStore((state) => state.setBrushSize);
  const setBrushHardness = useObjectsStore((state) => state.setBrushHardness);
  const undo = useObjectsStore((state) => state.undo);
  const redo = useObjectsStore((state) => state.redo);
  const isBrush = tool === "brush-add" || tool === "brush-erase";

  return (
    <div className="flex items-center gap-1 border-b px-3 py-1">
      {tools.map(({ id, label, shortcut, Icon }) => (
        <Tooltip key={id}>
          <TooltipTrigger asChild>
            <Button
              variant={tool === id ? "secondary" : "ghost"}
              size="icon-xs"
              aria-label={label}
              onClick={() => setTool(id)}
            >
              <Icon className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {label} ({shortcut})
          </TooltipContent>
        </Tooltip>
      ))}
      <div className="bg-border mx-1 h-4 w-px" />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Undo"
            disabled={!selectedClipId || !canUndo}
            onClick={() => selectedClipId && undo(selectedClipId)}
          >
            <Undo2 className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Undo</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Redo"
            disabled={!selectedClipId || !canRedo}
            onClick={() => selectedClipId && redo(selectedClipId)}
          >
            <Redo2 className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Redo</TooltipContent>
      </Tooltip>
      {isBrush ? (
        <div className="ml-2 flex items-center gap-2 text-[11px]">
          <span className="text-muted-foreground">Size</span>
          <Slider
            className="w-16"
            value={[brushSize]}
            min={4}
            max={200}
            step={2}
            onValueChange={(v) => setBrushSize(Array.isArray(v) ? (v[0] ?? 24) : v)}
          />
          <span className="w-7 tabular-nums">{brushSize}</span>
          <span className="text-muted-foreground">Hard</span>
          <Slider
            className="w-14"
            value={[brushHardness]}
            min={0}
            max={100}
            step={5}
            onValueChange={(v) => setBrushHardness(Array.isArray(v) ? (v[0] ?? 90) : v)}
          />
        </div>
      ) : null}
      {embeddingBusy ? <span className="text-muted-foreground ml-auto text-[10px]">encoding…</span> : null}
    </div>
  );
}
