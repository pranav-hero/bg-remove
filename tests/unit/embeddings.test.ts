import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { InferenceManager } from "../../electron/engine/infer/manager";
import { EmbeddingCache, EmbeddingService, preprocessRgbToNchw } from "../../electron/engine/seg/embeddings";

describe("frame embeddings & cache", () => {
  it("enforces LRU byte budget and evicts by clip", () => {
    const cache = new EmbeddingCache(100);
    const makeEntry = (clipId: string, frame: number, byteSize: number) => ({
      clipId,
      frame,
      modelId: "sam2.1-tiny-video",
      feats0: { dtype: "float32" as const, dims: [1], data: new Float32Array(1) },
      feats1: { dtype: "float32" as const, dims: [1], data: new Float32Array(1) },
      feats2: { dtype: "float32" as const, dims: [1], data: new Float32Array(1) },
      feats2NoMem: { dtype: "float32" as const, dims: [1], data: new Float32Array(1) },
      visionPosEmbed: { dtype: "float32" as const, dims: [1], data: new Float32Array(1) },
      byteSize,
    });
    cache.set(makeEntry("c1", 0, 40));
    cache.set(makeEntry("c1", 1, 40));
    cache.set(makeEntry("c2", 0, 40));
    expect(cache.bytes).toBeLessThanOrEqual(100);
    expect(cache.get("c1", 0, "sam2.1-tiny-video")).toBeNull();
    cache.evictClip("c2");
    expect(cache.bytes).toBe(40);
  });

  it("delivers only the last frame on 50 rapid interactive requests and logs encode p95", async () => {
    const modelsRoot = join(process.cwd(), "resources", "models");
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const service = new EmbeddingService(manager, modelsRoot, "balanced");
    const rgb = new Uint8Array(512 * 512 * 3).fill(128);
    const nchw = preprocessRgbToNchw(rgb, 512);
    expect(nchw.length).toBe(3 * 512 * 512);

    const results: Array<{ frame: number; ok: boolean }> = [];
    const promises = Array.from({ length: 50 }, (_, frame) =>
      service
        .prepareFrame("clip-rapid", frame, async () => rgb)
        .then(
          (res) => results.push({ frame: res.embeddings.frame, ok: true }),
          () => results.push({ frame, ok: false }),
        ),
    );
    await Promise.all(promises);
    const succeeded = results.filter((entry) => entry.ok);
    expect(succeeded).toEqual([{ frame: 49, ok: true }]);

    const timings: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await service.prepareFrame("clip-bench", i, async () => rgb);
      timings.push(res.encodeMs);
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[Math.floor(timings.length * 0.95)] ?? 0;
    console.log("EMBED_P95_MS", p95.toFixed(1));
    expect(p95).toBeLessThan(1500);

    const userReq = service.prepareFrame("clip-u", 0, async () => rgb, { priority: "user" });
    const prewarmReqs = Array.from({ length: 5 }, (_, f) =>
      service.prepareFrame("clip-p", f, async () => rgb, { priority: "interactive" }).catch(() => null),
    );
    const [userRes] = await Promise.all([userReq, ...prewarmReqs]);
    expect(userRes.embeddings.frame).toBe(0);
    await manager.unloadAll();
  });
});
