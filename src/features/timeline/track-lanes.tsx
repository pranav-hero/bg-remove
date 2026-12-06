"use client";

import { useAppStore } from "@/lib/store";
import { useObjectsStore } from "@/lib/objects-store";

export interface CoverageItem {
  frame: number;
  state: string;
}

export function TrackLanes({ coverageByObject }: { coverageByObject: Record<string, CoverageItem[]> }) {
  const objects = useObjectsStore((state) => state.objects);
  const frameCount = useAppStore((state) => state.viewer.frameCount);
  const setFrame = useAppStore((state) => state.setFrame);

  if (objects.length === 0 || frameCount <= 0) return null;

  return (
    <div className="mt-1.5 flex flex-col gap-1">
      {objects.map((obj) => {
        const items = coverageByObject[obj.id] ?? [];
        return (
          <div key={obj.id} className="flex items-center gap-2">
            <span className="text-muted-foreground w-16 truncate text-[10px]">{obj.name}</span>
            <div className="bg-muted relative h-2 flex-1 overflow-hidden rounded-sm">
              {items.map((item) => {
                const leftPct = (item.frame / Math.max(1, frameCount)) * 100;
                const widthPct = Math.max(1, 100 / Math.max(1, frameCount));
                const colorClass =
                  item.state === "stale"
                    ? "bg-amber-400"
                    : item.state === "lost"
                      ? "bg-red-500"
                      : item.state === "prompted"
                        ? "bg-sky-300"
                        : "bg-sky-500";
                return (
                  <button
                    key={item.frame}
                    type="button"
                    aria-label={`Jump to frame ${item.frame}`}
                    onClick={() => setFrame(item.frame)}
                    className={`absolute top-0 h-full ${colorClass}`}
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
