"use client";

import { Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { ImportZone } from "../clips/import-zone";
import { SettingsDialog } from "../settings/settings-dialog";

const statusColor: Record<string, string> = {
  running: "bg-emerald-500",
  starting: "bg-amber-500",
  failed: "bg-red-500",
  stopped: "bg-neutral-500",
};

export function TopBar() {
  const engineStatus = useAppStore((state) => state.engineStatus);

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold tracking-tight">BG Remover</span>
      </div>
      <Separator orientation="vertical" className="mx-1 h-5" />
      <ImportZone />
      <div className="ml-auto flex items-center gap-2">
        <div className="flex items-center gap-1.5 text-[11px]">
          <span className={cn("size-1.5 rounded-full", statusColor[engineStatus] ?? "bg-neutral-500")} />
          <span className="text-muted-foreground capitalize">{engineStatus}</span>
        </div>
        <SettingsDialog
          trigger={
            <Button variant="ghost" size="icon-sm" title="Settings" aria-label="Settings">
              <Settings />
            </Button>
          }
        />
      </div>
    </header>
  );
}
