"use client";

import { Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { request } from "@/lib/ipc";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { ImportZone } from "../clips/import-zone";
import { SettingsDialog } from "../settings/settings-dialog";
import { ShortcutsDialog } from "../shortcuts/shortcuts-dialog";

const statusColor: Record<string, string> = {
  running: "bg-emerald-500",
  starting: "bg-amber-500",
  failed: "bg-red-500",
  stopped: "bg-neutral-500",
};

export function TopBar() {
  const settings = useAppStore((state) => state.settings);
  const engineStatus = useAppStore((state) => state.engineStatus);
  const setSettings = useAppStore((state) => state.setSettings);

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold tracking-tight">BG Remover</span>
        <span className="text-muted-foreground text-[10px]">offline</span>
      </div>
      <Separator orientation="vertical" className="mx-1 h-5" />
      <ImportZone />
      <div className="ml-auto flex items-center gap-2">
        <div className="flex items-center gap-1.5 text-[11px]">
          <span className={cn("size-1.5 rounded-full", statusColor[engineStatus] ?? "bg-neutral-500")} />
          <span className="text-muted-foreground capitalize">{engineStatus}</span>
        </div>
        <Select
          value={settings?.resourceMode ?? "balanced"}
          onValueChange={(value) => {
            void request("settings:update", { resourceMode: value as "eco" | "balanced" | "max" })
              .then((next) => setSettings(next))
              .catch(() => undefined);
          }}
        >
          <SelectTrigger size="sm" className="w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="eco">Eco</SelectItem>
            <SelectItem value="balanced">Balanced</SelectItem>
            <SelectItem value="max">Max</SelectItem>
          </SelectContent>
        </Select>
        <ShortcutsDialog />
        <SettingsDialog
          trigger={
            <Button variant="ghost" size="icon-sm" title="Settings">
              <Settings />
            </Button>
          }
        />
      </div>
    </header>
  );
}
