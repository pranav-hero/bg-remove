"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ObjectsPanel } from "../objects/objects-panel";
import { OutputPanel } from "../output/output-panel";
import { QueuePanel } from "../queue/queue-panel";
import { RefinePanel } from "../refine/refine-panel";

export function RightPanel() {
  return (
    <Tabs defaultValue="objects" className="flex h-full min-h-0 flex-col">
      <div className="px-2 pt-2">
        <TabsList className="w-full">
          <TabsTrigger value="objects">Objects</TabsTrigger>
          <TabsTrigger value="refine">Refine</TabsTrigger>
          <TabsTrigger value="output">Output</TabsTrigger>
          <TabsTrigger value="queue">Queue</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="objects" className="min-h-0 flex-1">
        <ObjectsPanel />
      </TabsContent>
      <TabsContent value="refine" className="min-h-0 flex-1">
        <RefinePanel />
      </TabsContent>
      <TabsContent value="output" className="min-h-0 flex-1">
        <OutputPanel />
      </TabsContent>
      <TabsContent value="queue" className="min-h-0 flex-1">
        <QueuePanel />
      </TabsContent>
    </Tabs>
  );
}
