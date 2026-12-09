"use client";

import { useMemo } from "react";
import { useBootstrap } from "@/lib/use-bootstrap";
import { useShortcuts } from "@/lib/shortcuts";
import type { Shortcut } from "@/lib/shortcuts";
import { useObjectsStore } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";
import { RightPanel } from "../panels/right-panel";
import { Transport } from "../viewer/transport";
import { Viewer } from "../viewer/viewer";
import { TopBar } from "./top-bar";

export function AppShell() {
  useBootstrap();

  const shortcuts = useMemo<Shortcut[]>(
    () => [
      {
        keys: "space",
        label: "Play or pause",
        group: "Playback",
        handler: () => {
          const { viewer, updateViewer } = useAppStore.getState();
          updateViewer({ playing: !viewer.playing });
        },
      },
      {
        keys: "arrowleft",
        label: "Step back",
        group: "Playback",
        handler: () => {
          const { viewer, setFrame } = useAppStore.getState();
          setFrame(viewer.frame - 1);
        },
      },
      {
        keys: "arrowright",
        label: "Step forward",
        group: "Playback",
        handler: () => {
          const { viewer, setFrame } = useAppStore.getState();
          setFrame(viewer.frame + 1);
        },
      },
      {
        keys: "home",
        label: "First frame",
        group: "Playback",
        handler: () => useAppStore.getState().setFrame(0),
      },
      {
        keys: "end",
        label: "Last frame",
        group: "Playback",
        handler: () => {
          const { viewer, setFrame } = useAppStore.getState();
          setFrame(Math.max(0, viewer.frameCount - 1));
        },
      },
      {
        keys: "tab",
        label: "Toggle Original / Result",
        group: "Viewer",
        handler: () => {
          const appState = useAppStore.getState();
          const clip = selectSelectedClip(appState);
          if (!clip) return;
          const hasResult = useObjectsStore
            .getState()
            .objects.some((object) => object.clipId === clip.id && object.visible && object.prompts.length > 0);
          if (!hasResult) return;
          appState.updateViewer({ mode: appState.viewer.mode === "cutout" ? "source" : "cutout" });
        },
      },
      {
        keys: "mod+z",
        label: "Undo prompt",
        group: "Selection",
        handler: () => {
          const appState = useAppStore.getState();
          const clip = selectSelectedClip(appState);
          if (!clip) return;
          void useObjectsStore.getState().undoLastPrompt(clip, appState.viewer.frame);
        },
      },
      {
        keys: "v",
        label: "Smart select tool",
        group: "Selection",
        handler: () => useObjectsStore.getState().setToolMode("select"),
      },
      {
        keys: "b",
        label: "Brush add tool",
        group: "Selection",
        handler: () => useObjectsStore.getState().setToolMode("brush-add"),
      },
      {
        keys: "e",
        label: "Brush erase tool",
        group: "Selection",
        handler: () => useObjectsStore.getState().setToolMode("brush-erase"),
      },
    ],
    [],
  );

  useShortcuts(shortcuts);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <Viewer />
          <Transport />
        </main>
        <aside className="bg-card flex w-[292px] shrink-0 flex-col border-l">
          <div className="flex h-8 items-center border-b px-3">
            <span className="text-[11px] font-medium">Remove Background</span>
          </div>
          <RightPanel />
        </aside>
      </div>
    </div>
  );
}
