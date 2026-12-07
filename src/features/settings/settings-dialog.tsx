"use client";

import { useEffect, useState } from "react";
import type { Settings } from "@shared/settings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { request } from "@/lib/ipc";
import { humanError } from "@/lib/errors";
import { useAppStore } from "@/lib/store";
import { toast } from "sonner";

export function SettingsDialog({ trigger }: { trigger: React.ReactNode }) {
  const settings = useAppStore((state) => state.settings);
  const setSettings = useAppStore((state) => state.setSettings);
  const [cacheMB, setCacheMB] = useState<number | null>(null);

  useEffect(() => {
    void request("cache:stats", {})
      .then((res) => setCacheMB(Math.round(res.totalBytes / 1048576)))
      .catch(() => undefined);
  }, []);

  const patch = async (value: Partial<Settings>) => {
    try {
      const next = (await request("settings:update", value as never)) as Settings;
      setSettings(next);
    } catch (error) {
      toast.error(humanError(error));
    }
  };

  return (
    <Dialog>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Performance, storage, and export defaults.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs">Performance mode</span>
            <Select value={settings?.resourceMode ?? "balanced"} onValueChange={(value) => void patch({ resourceMode: value as Settings["resourceMode"] })}>
              <SelectTrigger size="sm" className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="eco">Eco (Low Power)</SelectItem>
                <SelectItem value="balanced">Balanced</SelectItem>
                <SelectItem value="max">Max Speed</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs">Auto-Eco on battery</span>
            <Switch className="after:inset-x-0" checked={settings?.autoEcoOnBattery ?? true} onCheckedChange={(value) => void patch({ autoEcoOnBattery: value })} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs">Cache limit (GB)</span>
            <Input
              type="number"
              className="h-8 w-24"
              min={1}
              max={500}
              defaultValue={settings?.cacheLimitGB ?? 40}
              onBlur={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value >= 1) void patch({ cacheLimitGB: value });
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs">Default export folder</span>
            <Button
              size="xs"
              variant="outline"
              className="max-w-48 truncate"
              onClick={() => {
                void request("files:chooseDir", { kind: "output" })
                  .then((result) => {
                    if (result.path) void patch({ outputDir: result.path });
                  })
                  .catch(() => undefined);
              }}
            >
              {settings?.outputDir ?? "Choose folder…"}
            </Button>
          </div>
          <Separator />
          <div className="text-muted-foreground flex items-center justify-between text-[11px]">
            <span>Cache: {cacheMB !== null ? `${cacheMB} MB` : "—"}</span>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  void request("cache:clear", { scope: "all" })
                    .then(() => {
                      setCacheMB(0);
                      toast.success("Cache cleared.");
                    })
                    .catch((e: unknown) => toast.error(humanError(e)));
                }}
              >
                Clear cache
              </Button>
              <Button size="xs" variant="outline" onClick={() => void request("app:openLogs", {}).catch(() => undefined)}>
                Open logs
              </Button>
            </div>
          </div>
        </div>
        <DialogFooter>
          <span className="text-muted-foreground text-[10px]">Changes save automatically.</span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
