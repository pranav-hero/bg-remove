"use client";

import { useEffect } from "react";
import type { MaskCandidate } from "@shared/selection";
import { engineCall } from "@/lib/engine-port";
import { getFrameCandidate, useObjectsStore } from "@/lib/objects-store";
import { selectSelectedClip, useAppStore } from "@/lib/store";

const MAX_MASK_CACHE = 400;
const maskMemoryCache = new Map<string, MaskCandidate | null>();

function cacheKey(clipId: string, objectId: string, frame: number, maskVersion: number): string {
  return `${clipId}:${objectId}:${frame}:v${maskVersion}`;
}

function getCached(key: string): MaskCandidate | null | undefined {
  if (!maskMemoryCache.has(key)) return undefined;
  const value = maskMemoryCache.get(key);
  maskMemoryCache.delete(key);
  maskMemoryCache.set(key, value ?? null);
  return value ?? null;
}

function setCached(key: string, candidate: MaskCandidate | null): void {
  if (maskMemoryCache.has(key)) maskMemoryCache.delete(key);
  maskMemoryCache.set(key, candidate);
  if (maskMemoryCache.size > MAX_MASK_CACHE) {
    const oldest = maskMemoryCache.keys().next().value;
    if (oldest !== undefined) maskMemoryCache.delete(oldest);
  }
}

export function useFrameMasks(): void {
  const clip = useAppStore(selectSelectedClip);
  const frame = useAppStore((state) => state.viewer.frame);
  const playing = useAppStore((state) => state.viewer.playing);
  const objects = useObjectsStore((state) => state.objects);
  const maskVersion = useObjectsStore((state) => state.maskVersion);
  const setFrameMasks = useObjectsStore((state) => state.setFrameMasks);

  useEffect(() => {
    if (!clip || clip.proxyState !== "ready" || objects.length === 0) {
      setFrameMasks(frame, {});
      return;
    }

    const immediate: Record<string, MaskCandidate | null> = {};
    const missingIds: string[] = [];
    for (const object of objects) {
      const prompted = getFrameCandidate(object, frame);
      if (prompted) {
        immediate[object.id] = prompted;
        setCached(cacheKey(clip.id, object.id, frame, maskVersion), prompted);
        continue;
      }
      const key = cacheKey(clip.id, object.id, frame, maskVersion);
      const cached = getCached(key);
      if (cached !== undefined) {
        immediate[object.id] = cached;
      } else {
        immediate[object.id] = null;
        missingIds.push(object.id);
      }
    }
    setFrameMasks(frame, immediate);
    if (missingIds.length === 0) return;

    let cancelled = false;
    const delay = playing ? 0 : 20;
    const timer = setTimeout(() => {
      void (async () => {
        const fetched = await Promise.all(
          missingIds.map(async (objectId) => {
            try {
              const result = await engineCall<{ found: boolean; candidate?: MaskCandidate }>("masks:read", {
                clipId: clip.id,
                objectId,
                frame,
              });
              const cand = result.found && result.candidate ? result.candidate : null;
              setCached(cacheKey(clip.id, objectId, frame, maskVersion), cand);
              return [objectId, cand] as const;
            } catch {
              return [objectId, null] as const;
            }
          }),
        );
        if (cancelled) return;
        const resolved = { ...immediate, ...Object.fromEntries(fetched) };
        setFrameMasks(frame, resolved);

        if (playing) return;
        const coverage = useObjectsStore.getState().coverageByObject;
        for (const offset of [1, -1, 2]) {
          const adj = frame + offset;
          if (adj < 0) continue;
          for (const objectId of missingIds) {
            if (!coverage[objectId]?.[adj]) continue;
            const key = cacheKey(clip.id, objectId, adj, maskVersion);
            if (maskMemoryCache.has(key)) continue;
            void engineCall<{ found: boolean; candidate?: MaskCandidate }>("masks:read", {
              clipId: clip.id,
              objectId,
              frame: adj,
            })
              .then((res) => {
                if (!cancelled) setCached(key, res.found && res.candidate ? res.candidate : null);
              })
              .catch(() => undefined);
          }
        }
      })();
    }, delay);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [clip, frame, playing, objects, maskVersion, setFrameMasks]);
}
