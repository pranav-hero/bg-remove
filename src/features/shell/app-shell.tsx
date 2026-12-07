"use client";

import { useMemo } from "react";
import { PanelLeft, PanelRight } from "lucide-react";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { useShortcuts } from "@/lib/shortcuts";
import type { Shortcut } from "@/lib/shortcuts";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";
import { useBootstrap } from "@/lib/use-bootstrap";
import { ClipList } from "../clips/clip-list";
import { RightPanel } from "../panels/right-panel";
import { Transport } from "../viewer/transport";
import { Viewer } from "../viewer/viewer";
import { StatusBar } from "./status-bar";
import { TopBar } from "./top-bar";

export function AppShell() {
  useBootstrap();
  const viewer = useAppStore((state) => state.viewer);
  const updateViewer = useAppStore((state) => state.updateViewer);
  const setFrame = useAppStore((state) => state.setFrame);
  const clip = useAppStore(selectSelectedClip);
  const setSelected = useAppStore((state) => state.setSelected);
  const clips = useAppStore((state) => state.clips);

  const shortcuts = useMemo<Shortcut[]>(() => {
    const modeKeys: Record<string, "source" | "mask" | "matte" | "cutout" | "composite"> = {
      "1": "source",
      "2": "mask",
      "3": "cutout",
      "4": "composite",
    };
    const list: Shortcut[] = [
      {
        keys: "space",
        label: "Play or pause",
        group: "Playback",
        handler: () => updateViewer({ playing: !viewer.playing }),
      },
      {
        keys: "arrowleft",
        label: "Step back",
        group: "Playback",
        handler: () => setFrame(viewer.frame - 1),
      },
      {
        keys: "shift+arrowleft",
        label: "Step back ten",
        group: "Playback",
        handler: () => setFrame(viewer.frame - 10),
      },
      {
        keys: "arrowright",
        label: "Step forward",
        group: "Playback",
        handler: () => setFrame(viewer.frame + 1),
      },
      {
        keys: "shift+arrowright",
        label: "Step forward ten",
        group: "Playback",
        handler: () => setFrame(viewer.frame + 10),
      },
      { keys: "home", label: "Go to in point", group: "View", handler: () => setFrame(viewer.inPoint) },
      { keys: "end", label: "Go to out point", group: "View", handler: () => setFrame(viewer.outPoint) },
      {
        keys: "i",
        label: "Set in point",
        group: "View",
        handler: () => updateViewer({ inPoint: Math.min(viewer.frame, viewer.outPoint) }),
      },
      {
        keys: "o",
        label: "Set out point",
        group: "View",
        handler: () => updateViewer({ outPoint: Math.max(viewer.frame, viewer.inPoint) }),
      },
    ];
    for (const [key, mode] of Object.entries(modeKeys)) {
      list.push({ keys: key, label: `${mode} display`, group: "View", handler: () => updateViewer({ mode }) });
    }
    const objState = useObjectsStore.getState();
    list.push(
      { keys: "v", label: "Select tool", group: "Selection", handler: () => objState.setTool("select") },
      { keys: "b", label: "Box tool", group: "Selection", handler: () => objState.setTool("box") },
      { keys: "p", label: "Brush add", group: "Selection", handler: () => objState.setTool("brush-add") },
      { keys: "e", label: "Brush erase", group: "Selection", handler: () => objState.setTool("brush-erase") },
      { keys: "h", label: "Hand tool", group: "Selection", handler: () => objState.setTool("hand") },
      {
        keys: "n",
        label: "New object",
        group: "Selection",
        handler: () => {
          const selected = useAppStore.getState().selectedId;
          if (selected) objState.addObject(selected, viewer.frameCount);
        },
      },
      { keys: "[", label: "Decrease brush size", group: "Selection", handler: () => useObjectsStore.getState().setBrushSize(useObjectsStore.getState().brushSize - 4) },
      { keys: "]", label: "Increase brush size", group: "Selection", handler: () => useObjectsStore.getState().setBrushSize(useObjectsStore.getState().brushSize + 4) },
      {
        keys: "tab",
        label: "Cycle candidate",
        group: "Selection",
        handler: () => {
          const activeId = useObjectsStore.getState().activeObjectId;
          if (activeId) useObjectsStore.getState().cycleCandidate(activeId, useAppStore.getState().viewer.frame);
        },
      },
      {
        keys: "mod+z",
        label: "Undo",
        group: "Edit",
        handler: () => {
          const selected = useAppStore.getState().selectedId;
          if (selected) useObjectsStore.getState().undo(selected);
        },
      },
      {
        keys: "mod+shift+z",
        label: "Redo",
        group: "Edit",
        handler: () => {
          const selected = useAppStore.getState().selectedId;
          if (selected) useObjectsStore.getState().redo(selected);
        },
      },
    );
    return list;
  }, [setFrame, updateViewer, viewer]);

  useShortcuts(shortcuts);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <aside className="bg-card flex w-[224px] shrink-0 flex-col border-r xl:w-[252px]">
          <div className="flex h-8 items-center gap-1 border-b px-2">
            <PanelLeft className="text-muted-foreground size-3" />
            <span className="text-[11px] font-medium">Clips</span>
            <span className="text-muted-foreground ml-auto text-[10px]">{clips.length}</span>
          </div>
          <ClipList />
        </aside>
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col">
            <Viewer />
            <Transport />
          </div>
        </main>
        <aside className="bg-card flex w-[292px] shrink-0 flex-col border-l xl:w-[312px]">
          <div className="flex h-8 items-center gap-1 border-b px-2">
            <PanelRight className="text-muted-foreground size-3" />
            <span className="text-[11px] font-medium">Inspector</span>
            <Separator orientation="vertical" className="mx-1 h-3" />
            <span className="text-muted-foreground truncate text-[10px]">{clip?.name ?? "No clip selected"}</span>
            {clips.length > 0 ? (
              <Button
                variant="ghost"
                size="icon-xs"
                className="ml-auto"
                title="Close clip"
                onClick={() => setSelected(null)}
              >
                ×
              </Button>
            ) : null}
          </div>
          <RightPanel />
        </aside>
      </div>
      <StatusBar />
    </div>
  );
}
