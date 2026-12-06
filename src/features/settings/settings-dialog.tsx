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
  const engineStatus = useAppStore((state) => state.engineStatus);
  const [bench, setBench] = useState<string | null>(null);
  const [cacheMB, setCacheMB] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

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

  const runBench = async () => {
    setBusy(true);
    setBench(null);
    try {
      const result = await request("engine:bench", { iterations: 100, bytes: 4 * 1024 * 1024 });
      setBench(
        `bridge p50 ${result.roundTripMs.p50.toFixed(2)} ms · p95 ${result.roundTripMs.p95.toFixed(2)} ms · ${result.throughputMBps.toFixed(0)} MB/s`,
      );
    } catch (error) {
      toast.error(humanError(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Resource use, cache and engine.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs">Resource mode</span>
            <Select value={settings?.resourceMode ?? "balanced"} onValueChange={(value) => void patch({ resourceMode: value as Settings["resourceMode"] })}>
              <SelectTrigger size="sm" className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="eco">Eco</SelectItem>
                <SelectItem value="balanced">Balanced</SelectItem>
                <SelectItem value="max">Max</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs">Auto-Eco on battery</span>
            <Switch checked={settings?.autoEcoOnBattery ?? true} onCheckedChange={(value) => void patch({ autoEcoOnBattery: value })} />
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
            <span className="text-xs">Unload engine after idle (min)</span>
            <Input
              type="number"
              className="h-8 w-24"
              min={0}
              max={120}
              defaultValue={settings?.engineIdleUnloadMin ?? 5}
              onBlur={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value >= 0) void patch({ engineIdleUnloadMin: value });
              }}
            />
          </div>
          <Separator />
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs">
              <span>Engine</span>
              <span className="text-muted-foreground capitalize">{engineStatus}</span>
            </div>
            <Button size="sm" variant="outline" onClick={runBench} disabled={busy}>
              {busy ? "Measuring…" : "Run engine bench"}
            </Button>
            {bench ? <p className="text-muted-foreground text-[11px] tabular-nums">{bench}</p> : null}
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
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  void request("app:diagnostics", {})
                    .then((res) => navigator.clipboard.writeText(res.report))
                    .then(() => toast.success("Diagnostics copied."))
                    .catch((e: unknown) => toast.error(humanError(e)));
                }}
              >
                Copy diagnostics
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
