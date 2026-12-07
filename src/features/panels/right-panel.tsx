"use client";

import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { ObjectsPanel } from "../objects/objects-panel";
import { OutputPanel } from "../output/output-panel";
import { RefinePanel } from "../refine/refine-panel";

export function RightPanel() {
  return (
    <ScrollArea className="h-full min-h-0">
      <div className="flex w-full min-w-0 flex-col overflow-x-hidden">
        <ObjectsPanel />
        <Separator />
        <RefinePanel />
        <Separator />
        <OutputPanel />
      </div>
    </ScrollArea>
  );
}
