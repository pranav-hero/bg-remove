"use client";

import { ScrollArea } from "@/components/ui/scroll-area";
import { ObjectsPanel } from "../objects/objects-panel";
import { RefineControls } from "../objects/refine-controls";
import { OutputPanel } from "../output/output-panel";

export function RightPanel() {
  return (
    <ScrollArea className="h-full min-h-0">
      <div className="flex w-full min-w-0 flex-col overflow-x-hidden">
        <ObjectsPanel />
        <RefineControls />
        <OutputPanel />
      </div>
    </ScrollArea>
  );
}
