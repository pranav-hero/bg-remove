"use client";

import { useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Eye, EyeOff, Lock, Plus, Trash2, Unlock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";

export function ObjectsPanel() {
  const clip = useAppStore(selectSelectedClip);
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  const objects = useObjectsStore((state) => state.objects);
  const activeId = useObjectsStore((state) => state.activeObjectId);
  const addObject = useObjectsStore((state) => state.addObject);
  const selectObject = useObjectsStore((state) => state.selectObject);
  const updateObject = useObjectsStore((state) => state.updateObject);
  const removeObject = useObjectsStore((state) => state.removeObject);
  const moveObject = useObjectsStore((state) => state.moveObject);
  const setFrame = useAppStore((state) => state.setFrame);
  const [editingId, setEditingId] = useState<string | null>(null);

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-2 p-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium">Objects</span>
          <Badge variant="secondary" className="h-4 px-1 text-[10px]">
            {objects.length}
          </Badge>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!clip}
          onClick={() => clip && addObject(clip.id, frameCount)}
        >
          <Plus className="mr-1 size-3.5" />
          Add object (N)
        </Button>
        {objects.length > 16 ? (
          <div className="text-destructive flex items-center gap-1.5 rounded border border-dashed p-1.5 text-[11px]">
            <AlertTriangle className="size-3.5 shrink-0" />
            <span>Over 16 objects may slow tracking.</span>
          </div>
        ) : null}
        <Separator />
        {objects.length === 0 ? (
          <div className="text-muted-foreground text-[11px]">
            {clip ? "Click an object in the viewer or press N." : "Select a clip first."}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {objects.map((obj, index) => {
              const active = obj.id === activeId;
              return (
                <div
                  key={obj.id}
                  onClick={() => selectObject(obj.id)}
                  className={cn(
                    "flex cursor-pointer flex-col gap-1 rounded-md border p-1.5 text-xs transition-colors",
                    active ? "bg-accent border-border" : "border-transparent hover:bg-accent/50",
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: obj.color }} />
                    {editingId === obj.id ? (
                      <Input
                        value={obj.name}
                        autoFocus
                        className="h-5 px-1 text-xs"
                        onChange={(e) => updateObject(obj.id, { name: e.target.value }, false)}
                        onBlur={() => setEditingId(null)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === "Escape") setEditingId(null);
                        }}
                      />
                    ) : (
                      <span
                        className="min-w-0 flex-1 truncate font-medium"
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setEditingId(obj.id);
                        }}
                      >
                        {obj.name}
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label={obj.solo ? "Unsolo object" : "Solo object"}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateObject(obj.id, { solo: !obj.solo });
                      }}
                      className={cn(
                        "rounded px-1 text-[10px] font-medium",
                        obj.solo ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      S
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={obj.visible ? "Hide object" : "Show object"}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateObject(obj.id, { visible: !obj.visible });
                      }}
                    >
                      {obj.visible ? <Eye className="size-3" /> : <EyeOff className="size-3 opacity-50" />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={obj.locked ? "Unlock object" : "Lock object"}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateObject(obj.id, { locked: !obj.locked });
                      }}
                    >
                      {obj.locked ? <Lock className="size-3" /> : <Unlock className="size-3 opacity-60" />}
                    </Button>
                  </div>
                  <div className="text-muted-foreground flex items-center justify-between text-[10px] tabular-nums">
                    <span>
                      f{obj.startFrame}–f{obj.endFrame} · {obj.prompts.length} prompts
                      {obj.candidates.length > 1 ? ` · c${obj.candidateIndex + 1}/${obj.candidates.length}` : ""}
                    </span>
                    <div className="flex items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Move up"
                        disabled={index === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveObject(obj.id, -1);
                        }}
                      >
                        <ArrowUp className="size-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Move down"
                        disabled={index === objects.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveObject(obj.id, 1);
                        }}
                      >
                        <ArrowDown className="size-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Delete object"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeObject(obj.id);
                        }}
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  </div>
                  {active && obj.prompts.length > 0 ? (
                    <div className="mt-1 flex flex-wrap gap-1 border-t pt-1">
                      {obj.prompts.map((prompt, pIndex) => (
                        <span
                          key={`${prompt.seq}-${pIndex}`}
                          className="bg-muted inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10px]"
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setFrame(prompt.frame);
                            }}
                            className="hover:underline"
                          >
                            f{prompt.frame} {prompt.kind}
                          </button>
                          <button
                            type="button"
                            aria-label="Delete prompt"
                            onClick={(e) => {
                              e.stopPropagation();
                              updateObject(obj.id, {
                                prompts: obj.prompts.filter((_, idx) => idx !== pIndex),
                              });
                            }}
                            className="text-muted-foreground hover:text-destructive"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </ScrollArea>
  );
}
