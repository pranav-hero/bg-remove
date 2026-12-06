"use client";

import { useEffect } from "react";
import type { MaskCandidate } from "@shared/selection";
import { engineCall } from "@/lib/engine-port";
import { useObjectsStore } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";

export function useFrameMasks(): void {
  const clip = useAppStore(selectSelectedClip);
  const frame = useAppStore((state) => state.viewer.frame);
  const objects = useObjectsStore((state) => state.objects);
  const maskVersion = useObjectsStore((state) => state.maskVersion);
  const setFrameMasks = useObjectsStore((state) => state.setFrameMasks);

  useEffect(() => {
    if (!clip || clip.proxyState !== "ready" || objects.length === 0) {
      setFrameMasks(frame, {});
      return;
    }
    const immediate: Record<string, MaskCandidate | null> = {};
    for (const object of objects) {
      const prompted = object.prompts.some((prompt) => prompt.frame === frame);
      immediate[object.id] = prompted ? (object.candidates[object.candidateIndex] ?? object.candidates[0] ?? null) : null;
    }
    setFrameMasks(frame, immediate);
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const entries = await Promise.all(
          objects.map(async (object) => {
            const prompted = object.prompts.some((prompt) => prompt.frame === frame);
            if (prompted) {
              const candidate = object.candidates[object.candidateIndex] ?? object.candidates[0] ?? null;
              return [object.id, candidate] as const;
            }
            try {
              const result = await engineCall<{ found: boolean; candidate?: MaskCandidate }>("masks:read", {
                clipId: clip.id,
                objectId: object.id,
                frame,
              });
              return [object.id, result.found && result.candidate ? result.candidate : null] as const;
            } catch {
              return [object.id, null] as const;
            }
          }),
        );
        if (cancelled) return;
        setFrameMasks(frame, Object.fromEntries(entries));
      })();
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [clip, frame, objects, maskVersion, setFrameMasks]);
}
